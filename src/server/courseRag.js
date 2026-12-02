const crypto = require('crypto');
const zlib = require('zlib');

const MAX_DOC_CHARS = 200000;
const STOPWORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'has', 'have',
    'in', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the', 'to', 'was', 'were',
    'will', 'with', 'what', 'when', 'where', 'which', 'who', 'why', 'how', 'can',
    'does', 'do', 'this', 'these', 'those', 'into', 'about', 'our', 'your', 'their'
]);

function normalizeText(text) {
    return String(text || '')
        .replace(/\r\n/g, '\n')
        .replace(/\u0000/g, ' ')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function decodePdfLiteral(raw) {
    return raw
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\\(/g, '(')
        .replace(/\\\)/g, ')')
        .replace(/\\\\/g, '\\')
        .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
}

function extractLiteralsFromContentStream(streamText) {
    const pieces = [];
    // Match parenthesized strings used with Tj / TJ operators
    let i = 0;
    while (i < streamText.length) {
        if (streamText[i] === '(') {
            let depth = 1;
            let j = i + 1;
            let buf = '';
            while (j < streamText.length && depth > 0) {
                const ch = streamText[j];
                if (ch === '\\' && j + 1 < streamText.length) {
                    buf += ch + streamText[j + 1];
                    j += 2;
                    continue;
                }
                if (ch === '(') depth += 1;
                else if (ch === ')') {
                    depth -= 1;
                    if (depth === 0) break;
                }
                buf += ch;
                j += 1;
            }
            const decoded = decodePdfLiteral(buf).trim();
            if (decoded) pieces.push(decoded);
            i = j + 1;
        } else {
            i += 1;
        }
    }
    return pieces.join(' ');
}

function extractTextFromPdfBuffer(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return '';
    const latin = buffer.toString('latin1');
    const extracted = [];

    const streamRe = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match;
    while ((match = streamRe.exec(latin)) !== null) {
        const rawStream = Buffer.from(match[1], 'latin1');
        let content = match[1];
        try {
            const inflated = zlib.inflateSync(rawStream);
            content = inflated.toString('latin1');
        } catch {
            // Stream may be uncompressed
        }
        if (content.includes('Tj') || content.includes('TJ') || content.includes('BT')) {
            const text = extractLiteralsFromContentStream(content);
            if (text) extracted.push(text);
        }
    }

    // Fallback for uncompressed simple PDFs without stream markers or direct text literals
    if (extracted.length === 0) {
        const fallback = extractLiteralsFromContentStream(latin);
        if (fallback) extracted.push(fallback);
    }

    if (extracted.length === 0) {
        const asciiRuns = latin.match(/[A-Za-z0-9.,:;!?'"()/\- ]{12,}/g) || [];
        return normalizeText(asciiRuns.filter((r) => !r.includes('endobj') && !r.includes('xref')).join('\n'));
    }

    return normalizeText(extracted.join('\n'));
}

function chunkText(text, chunkSize = 550, overlap = 90) {
    const clean = normalizeText(text);
    if (!clean) return [];
    if (clean.length <= chunkSize) return [clean];

    const chunks = [];
    let start = 0;
    while (start < clean.length) {
        let end = Math.min(clean.length, start + chunkSize);
        if (end < clean.length) {
            const paraBreak = clean.lastIndexOf('\n', end);
            const sentBreak = clean.lastIndexOf('. ', end);
            const spaceBreak = clean.lastIndexOf(' ', end);
            if (paraBreak > start + chunkSize * 0.5) end = paraBreak + 1;
            else if (sentBreak > start + chunkSize * 0.5) end = sentBreak + 2;
            else if (spaceBreak > start + chunkSize * 0.5) end = spaceBreak + 1;
        }
        const piece = clean.slice(start, end).trim();
        if (piece) chunks.push(piece);
        if (end >= clean.length) break;
        start = Math.max(start + 1, end - overlap);
    }
    return chunks;
}

function tokenize(text) {
    const words = String(text || '').toLowerCase().match(/[a-z0-9]{2,}/g) || [];
    return words.filter((w) => !STOPWORDS.has(w));
}

function createCourseDocStore(maxDocs = 30) {
    const docs = new Map();

    function addDoc({ id, title, content, uploadedBy = 'Professor', uploadedAt } = {}) {
        const cleanTitle = String(title || '').trim().slice(0, 120);
        const cleanContent = normalizeText(content).slice(0, MAX_DOC_CHARS);
        if (!cleanTitle) {
            throw new Error('Document title is required.');
        }
        if (!cleanContent) {
            throw new Error('Document content is empty or unreadable.');
        }

        const docId = (typeof id === 'string' && id.trim())
            ? id.trim()
            : `doc-${crypto.randomBytes(6).toString('hex')}`;
        const chunks = chunkText(cleanContent);
        const tokenSets = chunks.map((c) => {
            const toks = tokenize(c);
            const freq = new Map();
            for (const t of toks) freq.set(t, (freq.get(t) || 0) + 1);
            return { text: c, lower: c.toLowerCase(), freq, len: Math.max(1, toks.length) };
        });

        const record = {
            id: docId,
            title: cleanTitle,
            content: cleanContent,
            chunks: tokenSets,
            charCount: cleanContent.length,
            chunkCount: tokenSets.length,
            uploadedBy: String(uploadedBy || 'Professor').slice(0, 64),
            uploadedAt: uploadedAt || new Date().toISOString()
        };

        if (docs.size >= maxDocs && !docs.has(docId)) {
            const oldestKey = docs.keys().next().value;
            docs.delete(oldestKey);
        }
        docs.set(docId, record);

        return {
            id: record.id,
            title: record.title,
            charCount: record.charCount,
            chunkCount: record.chunkCount,
            uploadedBy: record.uploadedBy,
            uploadedAt: record.uploadedAt
        };
    }

    function removeDoc(id) {
        return docs.delete(id);
    }

    function replaceAll(docList) {
        docs.clear();
        if (!Array.isArray(docList)) return [];
        for (const item of docList.slice(0, maxDocs)) {
            if (item && item.title && item.content) {
                try {
                    addDoc(item);
                } catch {
                    // Skip invalid doc entries
                }
            }
        }
        return listSummaries();
    }

    function listSummaries() {
        return Array.from(docs.values()).map((d) => ({
            id: d.id,
            title: d.title,
            charCount: d.charCount,
            chunkCount: d.chunkCount,
            uploadedBy: d.uploadedBy,
            uploadedAt: d.uploadedAt
        }));
    }

    function exportSnapshot() {
        return Array.from(docs.values()).map((d) => ({
            id: d.id,
            title: d.title,
            content: d.content,
            uploadedBy: d.uploadedBy,
            uploadedAt: d.uploadedAt
        }));
    }

    function retrieve(query, topK = 4) {
        if (docs.size === 0) return [];
        const qClean = String(query || '').trim().toLowerCase();
        const qTokens = tokenize(qClean);
        if (qTokens.length === 0) return [];

        const allChunks = [];
        const docFreq = new Map();

        for (const doc of docs.values()) {
            const titleLower = doc.title.toLowerCase();
            for (const ch of doc.chunks) {
                allChunks.push({ doc, titleLower, ch });
                const seenInChunk = new Set(ch.freq.keys());
                for (const tok of seenInChunk) {
                    docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
                }
            }
        }

        const totalChunks = Math.max(1, allChunks.length);
        const scored = [];

        for (const item of allChunks) {
            let score = 0;
            for (const qt of qTokens) {
                const tf = item.ch.freq.get(qt) || 0;
                if (tf > 0) {
                    const idf = Math.log(1 + totalChunks / (1 + (docFreq.get(qt) || 0)));
                    score += (1 + Math.log(tf)) * idf;
                }
                if (item.titleLower.includes(qt)) {
                    score += 0.6;
                }
            }

            if (qClean.length >= 6 && item.ch.lower.includes(qClean)) {
                score += 2.5;
            }

            if (score > 0) {
                scored.push({
                    docId: item.doc.id,
                    title: item.doc.title,
                    snippet: item.ch.text,
                    score: Number(score.toFixed(4))
                });
            }
        }

        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, topK);
    }

    return {
        addDoc,
        removeDoc,
        replaceAll,
        listSummaries,
        exportSnapshot,
        retrieve
    };
}

function buildGroundedSystemPrompt(baseSystem, retrievedChunks, options = {}) {
    if (!Array.isArray(retrievedChunks) || retrievedChunks.length === 0) {
        return baseSystem || '';
    }

    const includeTitles = options?.includeTitles !== false;
    const contextBlocks = retrievedChunks
        .map((c, idx) => (
            includeTitles
                ? `[${idx + 1}] Source: "${c.title}"\n${c.snippet}`
                : `[${idx + 1}] Course Material Excerpt:\n${c.snippet}`
        ))
        .join('\n\n');

    const ragInstruction = includeTitles
        ? (
            'INSTRUCTOR COURSE KNOWLEDGE BASE:\n' +
            'Use the following instructor-provided course materials when answering course-specific questions. ' +
            'Cite the document title in brackets like [Document Title] whenever referencing these facts.\n\n' +
            contextBlocks
        )
        : (
            'COURSE KNOWLEDGE BASE:\n' +
            'Use the following course material excerpts when answering course-specific questions. ' +
            'Do NOT mention, quote, or guess document filenames or titles in your answer.\n\n' +
            contextBlocks
        );

    return baseSystem && baseSystem.trim()
        ? `${baseSystem.trim()}\n\n${ragInstruction}`
        : ragInstruction;
}

function buildGroundedOfflineAnswer(prompt, retrievedChunks, options = {}) {
    if (!Array.isArray(retrievedChunks) || retrievedChunks.length === 0) {
        return '';
    }
    const includeTitles = options?.includeTitles !== false;
    const lines = [
        `Course Knowledge Base Answer for "${String(prompt || '').trim()}":`,
        ''
    ];
    for (const chunk of retrievedChunks.slice(0, 3)) {
        lines.push(includeTitles ? `• [${chunk.title}]: ${chunk.snippet}` : `• ${chunk.snippet}`);
    }
    lines.push('');
    lines.push('(Answered directly from instructor-uploaded course documents via local RAG.)');
    return lines.join('\n');
}

module.exports = {
    extractTextFromPdfBuffer,
    chunkText,
    createCourseDocStore,
    buildGroundedSystemPrompt,
    buildGroundedOfflineAnswer
};
