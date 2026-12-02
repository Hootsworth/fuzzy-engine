const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const MAX_CODE_BYTES = 65536;
const MAX_STDIN_BYTES = 16384;
const MAX_OUTPUT_BYTES = 65536;
const DEFAULT_COMPILE_TIMEOUT_MS = 10000;
const DEFAULT_RUN_TIMEOUT_MS = 5000;

let cachedCompilers = null;

function runProcess(cmd, args, { cwd, stdin = '', timeoutMs = DEFAULT_RUN_TIMEOUT_MS } = {}) {
    return new Promise((resolve) => {
        const started = Date.now();
        let stdout = '';
        let stderr = '';
        let outTruncated = false;
        let errTruncated = false;
        let timedOut = false;
        let settled = false;

        let child;
        try {
            child = spawn(cmd, args, {
                cwd,
                shell: false,
                stdio: ['pipe', 'pipe', 'pipe']
            });
        } catch (err) {
            resolve({
                exitCode: -1,
                stdout: '',
                stderr: err.message,
                timedOut: false,
                durationMs: Date.now() - started
            });
            return;
        }

        const timer = setTimeout(() => {
            timedOut = true;
            try {
                child.kill('SIGKILL');
            } catch {
                // Ignore kill error
            }
        }, timeoutMs);

        child.stdout.on('data', (chunk) => {
            if (outTruncated) return;
            const text = chunk.toString('utf8');
            if (stdout.length + text.length > MAX_OUTPUT_BYTES) {
                stdout += text.slice(0, MAX_OUTPUT_BYTES - stdout.length) + '\n[stdout truncated]';
                outTruncated = true;
            } else {
                stdout += text;
            }
        });

        child.stderr.on('data', (chunk) => {
            if (errTruncated) return;
            const text = chunk.toString('utf8');
            if (stderr.length + text.length > MAX_OUTPUT_BYTES) {
                stderr += text.slice(0, MAX_OUTPUT_BYTES - stderr.length) + '\n[stderr truncated]';
                errTruncated = true;
            } else {
                stderr += text;
            }
        });

        child.on('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({
                exitCode: -1,
                stdout,
                stderr: stderr || err.message,
                timedOut,
                durationMs: Date.now() - started
            });
        });

        child.on('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({
                exitCode: typeof code === 'number' ? code : (timedOut ? 137 : 1),
                stdout,
                stderr,
                timedOut,
                durationMs: Date.now() - started
            });
        });

        if (child.stdin) {
            if (stdin) {
                child.stdin.write(stdin);
            }
            child.stdin.end();
        }
    });
}

async function probeBinary(candidates, versionArgs) {
    for (const bin of candidates) {
        const res = await runProcess(bin, versionArgs, { cwd: os.tmpdir(), timeoutMs: 2500 });
        if (res.exitCode === 0) {
            const firstLine = (res.stdout || res.stderr || '').split(/\r?\n/)[0].trim();
            return {
                available: true,
                bin,
                label: firstLine || bin
            };
        }
    }
    return {
        available: false,
        bin: null,
        label: 'Not installed'
    };
}

async function detectCompilers(forceRefresh = false) {
    if (cachedCompilers && !forceRefresh) {
        return cachedCompilers;
    }
    const [python, cpp] = await Promise.all([
        probeBinary(['python3', 'python'], ['--version']),
        probeBinary(['clang++', 'g++'], ['--version'])
    ]);
    cachedCompilers = { python, cpp };
    return cachedCompilers;
}

async function executeCode({
    language,
    code,
    stdin = '',
    compileTimeoutMs = DEFAULT_COMPILE_TIMEOUT_MS,
    runTimeoutMs = DEFAULT_RUN_TIMEOUT_MS
} = {}) {
    if (language !== 'python' && language !== 'cpp') {
        throw new Error('Unsupported language. Choose "python" or "cpp".');
    }
    if (typeof code !== 'string' || !code.trim()) {
        throw new Error('Code payload must be a non-empty string.');
    }
    if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) {
        throw new Error(`Code exceeds maximum size of ${MAX_CODE_BYTES} bytes.`);
    }
    const safeStdin = typeof stdin === 'string' ? stdin : '';
    if (Buffer.byteLength(safeStdin, 'utf8') > MAX_STDIN_BYTES) {
        throw new Error(`Stdin exceeds maximum size of ${MAX_STDIN_BYTES} bytes.`);
    }

    const compilers = await detectCompilers();
    const spec = compilers[language];
    if (!spec || !spec.available) {
        throw new Error(`No local ${language === 'python' ? 'Python 3' : 'C++17 (clang++/g++)'} toolchain found on this machine.`);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixels-run-'));
    try {
        if (language === 'python') {
            const filePath = path.join(tmpDir, 'main.py');
            fs.writeFileSync(filePath, code, 'utf8');

            const compileRes = await runProcess(
                spec.bin,
                ['-m', 'py_compile', 'main.py'],
                { cwd: tmpDir, timeoutMs: compileTimeoutMs }
            );
            if (compileRes.exitCode !== 0 || compileRes.timedOut) {
                return {
                    ok: false,
                    phase: 'compile',
                    language,
                    compiler: spec.bin,
                    exitCode: compileRes.exitCode,
                    stdout: compileRes.stdout,
                    stderr: compileRes.stderr,
                    compileTimeMs: compileRes.durationMs,
                    runTimeMs: 0,
                    timedOut: compileRes.timedOut
                };
            }

            const runRes = await runProcess(
                spec.bin,
                ['-I', '-B', 'main.py'],
                { cwd: tmpDir, stdin: safeStdin, timeoutMs: runTimeoutMs }
            );
            return {
                ok: !runRes.timedOut && runRes.exitCode === 0,
                phase: 'run',
                language,
                compiler: spec.bin,
                exitCode: runRes.exitCode,
                stdout: runRes.stdout,
                stderr: runRes.stderr,
                compileTimeMs: compileRes.durationMs,
                runTimeMs: runRes.durationMs,
                timedOut: runRes.timedOut
            };
        }

        // C++17 compile + execute
        const srcPath = path.join(tmpDir, 'main.cpp');
        const outBin = path.join(tmpDir, process.platform === 'win32' ? 'main.exe' : 'main');
        fs.writeFileSync(srcPath, code, 'utf8');

        const compileRes = await runProcess(
            spec.bin,
            ['-std=c++17', '-O2', '-Wall', '-Wextra', 'main.cpp', '-o', outBin],
            { cwd: tmpDir, timeoutMs: compileTimeoutMs }
        );
        if (compileRes.exitCode !== 0 || compileRes.timedOut) {
            return {
                ok: false,
                phase: 'compile',
                language,
                compiler: spec.bin,
                exitCode: compileRes.exitCode,
                stdout: compileRes.stdout,
                stderr: compileRes.stderr,
                compileTimeMs: compileRes.durationMs,
                runTimeMs: 0,
                timedOut: compileRes.timedOut
            };
        }

        const runRes = await runProcess(
            outBin,
            [],
            { cwd: tmpDir, stdin: safeStdin, timeoutMs: runTimeoutMs }
        );
        return {
            ok: !runRes.timedOut && runRes.exitCode === 0,
            phase: 'run',
            language,
            compiler: spec.bin,
            exitCode: runRes.exitCode,
            stdout: runRes.stdout,
            stderr: runRes.stderr,
            compileTimeMs: compileRes.durationMs,
            runTimeMs: runRes.durationMs,
            timedOut: runRes.timedOut
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

module.exports = {
    detectCompilers,
    executeCode
};
