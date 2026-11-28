const crypto = require('crypto');

function canonicalStringify(value) {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        const items = value.map((item) => (item === undefined ? 'null' : canonicalStringify(item)));
        return `[${items.join(',')}]`;
    }
    const keys = Object.keys(value).sort();
    const pairs = [];
    for (const key of keys) {
        const val = value[key];
        if (val === undefined) continue;
        pairs.push(`${JSON.stringify(key)}:${canonicalStringify(val)}`);
    }
    return `{${pairs.join(',')}}`;
}

function sha256Hex(input) {
    return crypto.createHash('sha256').update(input).digest('hex');
}

function createNodeIdentity() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' });
    const publicKeyB64 = publicKeyDer.toString('base64');
    const fingerprint = sha256Hex(publicKeyDer).slice(0, 12);

    function signPayload(obj) {
        const data = Buffer.from(canonicalStringify(obj), 'utf8');
        return crypto.sign(null, data, privateKey).toString('base64');
    }

    return {
        publicKeyB64,
        fingerprint,
        signPayload
    };
}

function verifySignature(obj, signatureB64, publicKeyB64) {
    if (typeof signatureB64 !== 'string' || typeof publicKeyB64 !== 'string') {
        return false;
    }
    try {
        const keyDer = Buffer.from(publicKeyB64, 'base64');
        const publicKey = crypto.createPublicKey({ key: keyDer, format: 'der', type: 'spki' });
        const data = Buffer.from(canonicalStringify(obj), 'utf8');
        const sig = Buffer.from(signatureB64, 'base64');
        return crypto.verify(null, data, publicKey, sig);
    } catch {
        return false;
    }
}

module.exports = {
    canonicalStringify,
    sha256Hex,
    createNodeIdentity,
    verifySignature
};
