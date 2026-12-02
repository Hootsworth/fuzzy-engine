import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { detectCompilers, executeCode } = require('../src/server/codeRunner.js');
const { createAppServer } = require('../src/server/httpServer.js');

test('detectCompilers finds Python 3 and C++17 compiler on host', async () => {
    const compilers = await detectCompilers(true);
    assert.equal(compilers.python.available, true);
    assert.equal(compilers.cpp.available, true);
});

test('Python 3 runner compiles, reads stdin, and returns exact stdout', async () => {
    const res = await executeCode({
        language: 'python',
        code: 'import sys\nname = sys.stdin.read().strip()\nprint(f"hello {name}", 2 + 3)',
        stdin: 'CARA\n'
    });
    assert.equal(res.ok, true);
    assert.equal(res.phase, 'run');
    assert.equal(res.exitCode, 0);
    assert.equal(res.stdout.trim(), 'hello CARA 5');
});

test('Python 3 runner reports syntax errors cleanly', async () => {
    const res = await executeCode({
        language: 'python',
        code: 'def broken(:\n    pass\n'
    });
    assert.equal(res.ok, false);
    assert.equal(res.phase, 'compile');
    assert.ok(res.stderr.length > 0);
});

test('C++17 runner compiles and executes program with stdin', async () => {
    const res = await executeCode({
        language: 'cpp',
        code: `#include <iostream>\n#include <vector>\nint main() {\n  int n; std::cin >> n;\n  std::vector<int> v{1, 2, 3};\n  int s = 0; for (int x : v) s += x * n;\n  std::cout << "cpp=" << s << "\\n";\n  return 0;\n}`,
        stdin: '4\n'
    });
    assert.equal(res.ok, true);
    assert.equal(res.phase, 'run');
    assert.equal(res.exitCode, 0);
    assert.equal(res.stdout.trim(), 'cpp=24');
});

test('C++17 runner reports compiler errors cleanly', async () => {
    const res = await executeCode({
        language: 'cpp',
        code: 'int main() { return undeclared_var; }'
    });
    assert.equal(res.ok, false);
    assert.equal(res.phase, 'compile');
    assert.ok(res.stderr.length > 0);
});

test('Code runner enforces execution timeout on infinite loop', async () => {
    const res = await executeCode({
        language: 'python',
        code: 'while True:\n    pass\n',
        runTimeoutMs: 250
    });
    assert.equal(res.ok, false);
    assert.equal(res.timedOut, true);
});

test('HTTP /api/code/run requires session token and executes Python & C++17', async () => {
    const node = await createAppServer({ startPort: 0, enableUdp: false, host: '127.0.0.1' });
    try {
        const base = `http://127.0.0.1:${node.port}`;

        const unauth = await fetch(`${base}/api/code/run`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ language: 'python', code: 'print(1)' })
        });
        assert.equal(unauth.status, 403);

        const pyRes = await fetch(`${base}/api/code/run`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': node.sessionToken
            },
            body: JSON.stringify({ language: 'python', code: 'print(6 * 7)' })
        });
        assert.equal(pyRes.status, 200);
        const pyJson = await pyRes.json();
        assert.equal(pyJson.ok, true);
        assert.equal(pyJson.stdout.trim(), '42');

        const cppRes = await fetch(`${base}/api/code/run`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Pixels-Token': node.sessionToken
            },
            body: JSON.stringify({
                language: 'cpp',
                code: '#include <iostream>\nint main(){ std::cout << 7 * 7 << "\\n"; return 0; }'
            })
        });
        assert.equal(cppRes.status, 200);
        const cppJson = await cppRes.json();
        assert.equal(cppJson.ok, true);
        assert.equal(cppJson.stdout.trim(), '49');
    } finally {
        await node.close();
    }
});

test('Zero emojis exist anywhere in public/ (.html, .js, .css)', () => {
    const emojiRe = /[\p{Extended_Pictographic}\uFE0F\u2600-\u27BF\u2300-\u23FF]/gu;
    const files = [];
    function walk(dir) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (/\.(html|js|css)$/.test(entry.name)) files.push(full);
        }
    }
    walk(path.resolve('public'));

    const violations = [];
    for (const file of files) {
        const text = fs.readFileSync(file, 'utf8');
        const matches = text.match(emojiRe);
        if (matches) {
            violations.push(`${file}: ${[...new Set(matches)].join(' ')}`);
        }
    }
    assert.deepEqual(violations, []);
});
