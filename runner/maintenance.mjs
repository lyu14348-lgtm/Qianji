/** Heartbeat and read-only capability refresh continue while the native task owns its turn. */
export class RunnerMaintenance {
  constructor({
    request,
    epoch,
    discover,
    onLost = () => {},
    clock = Date.now,
    periodMs = 5000,
    refreshMs = 120000,
  }) {
    Object.assign(this, {
      request,
      epoch,
      discover,
      onLost,
      clock,
      periodMs,
      refreshMs,
    });
    this.stopped = true;
    this.healthy = false;
    this.nextRefresh = 0;
  }
  async heartbeat() {
    if (this.stopped || this.beating) return;
    this.beating = true;
    try {
      const value = await this.request("/heartbeat", { epoch: this.epoch });
      if (this.stopped) return;
      if (value.epoch !== this.epoch)
        throw Object.assign(new Error("Epoch changed"), { status: 409 });
      this.healthy = true;
    } catch (error) {
      this.healthy = false;
      if ([401, 409].includes(error.status)) {
        this.stop();
        this.onLost();
      }
    } finally {
      this.beating = false;
    }
  }
  async refresh() {
    if (
      this.stopped ||
      !this.healthy ||
      this.refreshing ||
      this.clock() < this.nextRefresh
    )
      return;
    this.refreshing = true;
    try {
      const snapshots = await this.discover();
      for (const snapshot of snapshots) {
        if (this.stopped || !this.healthy) return;
        await this.request("/snapshots", { epoch: this.epoch, snapshot });
      }
      this.nextRefresh = this.clock() + this.refreshMs;
    } catch {
      this.nextRefresh = this.clock() + Math.min(30000, this.refreshMs);
    } finally {
      this.refreshing = false;
    }
  }
  async start() {
    this.stopped = false;
    await this.heartbeat();
    if (this.stopped) return;
    this.heartbeatTimer = setInterval(
      () => void this.heartbeat(),
      this.periodMs,
    );
    this.discoveryTimer = setInterval(() => void this.refresh(), this.periodMs);
    await this.refresh();
  }
  stop() {
    this.stopped = true;
    this.healthy = false;
    clearInterval(this.heartbeatTimer);
    clearInterval(this.discoveryTimer);
  }
}
