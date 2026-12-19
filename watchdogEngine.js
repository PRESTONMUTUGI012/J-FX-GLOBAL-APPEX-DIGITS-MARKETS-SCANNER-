/**
 * WatchdogEngine: Monitors Deriv pip_size, epoch monotonicity/gaps,
 * heartbeat arrival intervals, and JSON payload schema changes.
 */
class WatchdogEngine {
    constructor(onUpdateAlert) {
        this.onUpdateAlert = onUpdateAlert;
        this.specs = new Map();
        this.lastEpoch = new Map();
        this.lastSeenMs = new Map();
        this.schemaVersion = null;
        this.flagged = new Set();
    }

    registerSymbol(symbol, meta = {}) {
        const prev = this.specs.get(symbol);
        const nextSpec = {
            pipSize: Number(meta.pipSize ?? prev?.pipSize ?? 2),
            symbolType: meta.symbolType ?? prev?.symbolType ?? '',
            market: meta.market ?? prev?.market ?? 'synthetic_index'
        };
        if (prev && prev.pipSize !== nextSpec.pipSize) {
            this.flag(symbol, `pip_size changed ${prev.pipSize} -> ${nextSpec.pipSize}`);
        }
        this.specs.set(symbol, nextSpec);
    }

    inspectTick(symbol, tick) {
        const now = Date.now();
        const epoch = Number(tick.epoch);
        const incomingPip = typeof tick.pip_size === 'number' ? tick.pip_size : null;
        const spec = this.specs.get(symbol) || { pipSize: incomingPip ?? 2 };

        const reasons = [];
        if (incomingPip !== null && incomingPip !== spec.pipSize) {
            spec.pipSize = incomingPip;
            this.specs.set(symbol, spec);
            reasons.push(`tick pip_size shifted to ${incomingPip}`);
        }

        const prevEpoch = this.lastEpoch.get(symbol);
        if (prevEpoch !== undefined) {
            const delta = epoch - prevEpoch;
            if (delta <= 0) reasons.push(`non-monotonic epoch (${prevEpoch} -> ${epoch})`);
            if (delta > 30) reasons.push(`epoch gap ${delta}s`);
        }
        this.lastEpoch.set(symbol, epoch);

        const prevMs = this.lastSeenMs.get(symbol);
        if (prevMs && now - prevMs > 12000) {
            reasons.push(`heartbeat stall (${Math.round((now - prevMs) / 1000)}s)`);
        }
        this.lastSeenMs.set(symbol, now);

        const schemaKeys = Object.keys(tick).sort().join(',');
        if (this.schemaVersion && this.schemaVersion !== schemaKeys) {
            reasons.push('Deriv tick payload schema modified');
        }
        this.schemaVersion = schemaKeys;

        if (reasons.length) {
            this.flag(symbol, reasons.join('; '));
            return { status: 'UPDATE_DETECTED', reasons };
        }
        return { status: 'OK', reasons: [] };
    }

    checkHeartbeats(staleAfterMs = 18000) {
        const now = Date.now();
        const stale = [];
        for (const [symbol, ms] of this.lastSeenMs.entries()) {
            if (now - ms > staleAfterMs) stale.push(symbol);
        }
        return stale;
    }

    flag(symbol, detail) {
        const key = `${symbol}:${detail}`;
        if (this.flagged.has(key)) return;
        this.flagged.add(key);
        if (typeof this.onUpdateAlert === 'function') {
            this.onUpdateAlert(symbol, detail);
        }
    }

    getStatus(symbol) {
        const now = Date.now();
        const seen = this.lastSeenMs.get(symbol) || 0;
        const hasFlag = [...this.flagged].some(k => k.startsWith(`${symbol}:`));
        if (hasFlag) return { label: 'UPDATE SIGNALED', cls: 'badge-drift' };
        if (!seen || now - seen > 18000) return { label: 'STALE / NO HEARTBEAT', cls: 'badge-stale' };
        return { label: 'VERIFIED SYNC', cls: 'badge-aplus' };
    }
}
