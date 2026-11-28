const { canonicalStringify, sha256Hex } = require('./crypto');

const GENESIS_HASH = '0'.repeat(64);

function createAuditLedger(maxEntries = 500) {
    const entries = [];

    function append({ type, actor, data }) {
        const index = entries.length;
        const prevHash = index === 0 ? GENESIS_HASH : entries[index - 1].entryHash;
        const timestamp = new Date().toISOString();
        const body = {
            index,
            timestamp,
            type: String(type || 'EVENT'),
            actor: String(actor || 'local'),
            data: data ?? {},
            prevHash
        };
        const entryHash = sha256Hex(canonicalStringify(body));
        const entry = { ...body, entryHash };
        entries.push(entry);

        if (entries.length > maxEntries) {
            entries.shift();
        }
        return entry;
    }

    function getEntries() {
        return entries.map((e) => ({ ...e }));
    }

    function verifyChain() {
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            const expectedPrev = i === 0 ? GENESIS_HASH : entries[i - 1].entryHash;
            if (e.prevHash !== expectedPrev) {
                return { valid: false, count: entries.length, brokenIndex: i };
            }
            const body = {
                index: e.index,
                timestamp: e.timestamp,
                type: e.type,
                actor: e.actor,
                data: e.data,
                prevHash: e.prevHash
            };
            const recomputed = sha256Hex(canonicalStringify(body));
            if (e.entryHash !== recomputed) {
                return { valid: false, count: entries.length, brokenIndex: i };
            }
        }
        return { valid: true, count: entries.length, brokenIndex: null };
    }

    return {
        append,
        getEntries,
        verifyChain
    };
}

module.exports = {
    GENESIS_HASH,
    createAuditLedger
};
