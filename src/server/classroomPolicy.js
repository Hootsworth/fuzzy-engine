function clampInt(value, min, max, fallback) {
    const parsed = Number.parseInt(String(value), 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

function createClassroomPolicyStore() {
    let blackboardLocked = false;
    const sharedAi = {
        enabled: false,
        apiKey: '',
        perStudentPerMin: 5,
        perStudentSessionCap: 25,
        classroomSessionCap: 150,
        maxOutputTokens: 2048
    };

    const studentUsage = new Map();
    let classroomUsed = 0;

    function normalizeStudentKey(raw) {
        const clean = typeof raw === 'string' ? raw.trim() : '';
        return clean || 'anonymous';
    }

    function resetUsage() {
        studentUsage.clear();
        classroomUsed = 0;
    }

    function updatePolicy(patch = {}) {
        if (!patch || typeof patch !== 'object') {
            return getPublicPolicy();
        }

        if (typeof patch.blackboardLocked === 'boolean') {
            blackboardLocked = patch.blackboardLocked;
        }

        if (typeof patch.apiKey === 'string') {
            sharedAi.apiKey = patch.apiKey.trim();
        }

        if (patch.sharedAi && typeof patch.sharedAi === 'object') {
            const cfg = patch.sharedAi;
            if (typeof cfg.enabled === 'boolean') {
                sharedAi.enabled = cfg.enabled;
            }
            if (typeof cfg.apiKey === 'string') {
                sharedAi.apiKey = cfg.apiKey.trim();
            }
            if (cfg.perStudentPerMin !== undefined) {
                sharedAi.perStudentPerMin = clampInt(cfg.perStudentPerMin, 1, 60, sharedAi.perStudentPerMin);
            }
            if (cfg.perStudentSessionCap !== undefined) {
                sharedAi.perStudentSessionCap = clampInt(cfg.perStudentSessionCap, 1, 500, sharedAi.perStudentSessionCap);
            }
            if (cfg.classroomSessionCap !== undefined) {
                sharedAi.classroomSessionCap = clampInt(cfg.classroomSessionCap, 1, 5000, sharedAi.classroomSessionCap);
            }
            if (cfg.maxOutputTokens !== undefined) {
                sharedAi.maxOutputTokens = clampInt(cfg.maxOutputTokens, 64, 8192, sharedAi.maxOutputTokens);
            }
        }

        if (patch.resetUsage === true) {
            resetUsage();
        }

        return getPublicPolicy();
    }

    function consumeQuota(studentKey, now = Date.now()) {
        if (!sharedAi.enabled) {
            return {
                allowed: false,
                rateLimited: false,
                reason: 'Instructor shared AI is currently disabled.'
            };
        }
        if (!sharedAi.apiKey) {
            return {
                allowed: false,
                rateLimited: false,
                reason: 'Instructor has not configured a shared API key yet.'
            };
        }

        if (classroomUsed >= sharedAi.classroomSessionCap) {
            return {
                allowed: false,
                rateLimited: true,
                reason: `Classroom shared AI limit reached (${classroomUsed}/${sharedAi.classroomSessionCap} requests).`
            };
        }

        const key = normalizeStudentKey(studentKey);
        let entry = studentUsage.get(key);
        if (!entry) {
            entry = { total: 0, timestamps: [] };
            studentUsage.set(key, entry);
        }

        const windowStart = now - 60000;
        entry.timestamps = entry.timestamps.filter((ts) => ts > windowStart);

        if (entry.total >= sharedAi.perStudentSessionCap) {
            return {
                allowed: false,
                rateLimited: true,
                reason: `Your session AI limit (${sharedAi.perStudentSessionCap} requests) has been reached.`
            };
        }

        if (entry.timestamps.length >= sharedAi.perStudentPerMin) {
            const oldest = entry.timestamps[0];
            const retryAfterSec = Math.max(1, Math.ceil((oldest + 60000 - now) / 1000));
            return {
                allowed: false,
                rateLimited: true,
                retryAfterSec,
                reason: `Rate limit reached (${sharedAi.perStudentPerMin}/min). Try again in ${retryAfterSec}s.`
            };
        }

        entry.timestamps.push(now);
        entry.total += 1;
        classroomUsed += 1;

        return {
            allowed: true,
            remainingStudent: Math.max(0, sharedAi.perStudentSessionCap - entry.total),
            remainingClassroom: Math.max(0, sharedAi.classroomSessionCap - classroomUsed),
            maxOutputTokens: sharedAi.maxOutputTokens
        };
    }

    function getSharedApiKey() {
        return sharedAi.apiKey;
    }

    function isBlackboardLocked() {
        return Boolean(blackboardLocked);
    }

    function getPublicPolicy(studentKey = '') {
        const key = typeof studentKey === 'string' && studentKey.trim() ? studentKey.trim() : '';
        const studentEntry = key ? studentUsage.get(key) : null;
        const studentUsed = studentEntry ? studentEntry.total : 0;

        return {
            blackboardLocked: Boolean(blackboardLocked),
            sharedAi: {
                enabled: Boolean(sharedAi.enabled),
                hasKey: Boolean(sharedAi.apiKey),
                perStudentPerMin: sharedAi.perStudentPerMin,
                perStudentSessionCap: sharedAi.perStudentSessionCap,
                classroomSessionCap: sharedAi.classroomSessionCap,
                maxOutputTokens: sharedAi.maxOutputTokens,
                classroomUsed,
                classroomRemaining: Math.max(0, sharedAi.classroomSessionCap - classroomUsed),
                activeStudents: studentUsage.size,
                studentUsed,
                studentRemaining: Math.max(0, sharedAi.perStudentSessionCap - studentUsed)
            }
        };
    }

    return {
        updatePolicy,
        consumeQuota,
        resetUsage,
        getSharedApiKey,
        isBlackboardLocked,
        getPublicPolicy
    };
}

module.exports = {
    createClassroomPolicyStore
};
