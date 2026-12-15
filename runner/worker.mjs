import { randomUUID, createHash } from "node:crypto";
const hash = (v) => createHash("sha256").update(v).digest("hex");

/** Only locally installed, verified launch factories can execute; server claims cannot supply commands. */
export class RunWorker {
  constructor({
    request,
    journal,
    prepareLaunch,
    epoch,
    progressMs = 8000,
    maxDurationMs = 900000,
  }) {
    this.request = request;
    this.journal = journal;
    this.prepareLaunch = prepareLaunch;
    this.epoch = epoch;
    this.progressMs = progressMs;
    this.maxDurationMs = maxDurationMs;
    this.busy = false;
    this.claimId = randomUUID();
  }
  async recover() {
    // A restarted process cannot prove that its former process tree stopped.
    // Never replay a task, create a new turn, or revive a lease here.
    for (const record of await this.journal.entries()) {
      if (record.phase === "finished") continue;
      if (!record.finish) {
        record.phase = "reconcile_required";
        record.finish = {
          epoch: record.epoch,
          fence: record.fence,
          claimId: record.claimId,
          eventId: randomUUID(),
          outcome: "outcome_unknown",
          stopVerified: false,
          summary: "原端进程重启，旧运行状态须核对；未自动重放任务",
        };
        await this.journal.put(record);
      }
      try {
        await this.request(`/runs/${record.id}/finish`, record.finish);
        record.phase = "finished";
        await this.journal.put(record);
      } catch {
        // Preserve evidence and the same event ID for retry; a rejected report is not success.
      }
    }
  }
  stop() {
    this.controller?.abort();
  }
  async tick() {
    if (this.busy || typeof this.prepareLaunch !== "function") return false;
    this.busy = true;
    try {
      // Pending old evidence blocks new work on this endpoint, even if server state is stale.
      if ((await this.journal.entries()).some((r) => r.phase !== "finished"))
        return false;
      const { run } = await this.request("/claim", {
        epoch: this.epoch,
        claimId: this.claimId,
      });
      if (!run) return false;
      await this.execute(run);
      return true;
    } finally {
      this.busy = false;
    }
  }
  async execute(run) {
    let launch;
    try {
      // prepareLaunch must compare the actual path, device, account, CLI version and policy;
      // it must not launch a process. No remote command or model-selected sandbox is accepted.
      launch = await this.prepareLaunch(run);
      if (!launch || typeof launch.execute !== "function")
        throw new Error("Not admitted");
    } catch {
      await this.request(`/runs/${run.id}/decline`, {
        epoch: this.epoch,
        fence: run.fence,
        claimId: run.claimId || this.claimId,
        eventId: randomUUID(),
      });
      return;
    }
    const record = {
      id: run.id,
      taskId: run.taskId,
      deviceId: run.deviceId,
      workspaceId: run.workspaceId,
      epoch: this.epoch,
      fence: run.fence,
      claimId: run.claimId || this.claimId,
      provider: run.provider,
      model: run.model,
      phase: "start_pending",
      startEventId: randomUUID(),
    };
    await this.journal.put(record);
    let acknowledged = false;
    const controller = (this.controller = new AbortController());
    let progress;
    const deadline = setTimeout(() => controller.abort(), this.maxDurationMs);
    try {
      const start = await this.request(`/runs/${run.id}/start`, {
        epoch: this.epoch,
        fence: run.fence,
        claimId: record.claimId,
        eventId: record.startEventId,
      });
      if (
        !start.accepted ||
        start.runId !== run.id ||
        start.fence !== run.fence
      )
        throw new Error("Start not confirmed");
      acknowledged = true;
      record.phase = "launch_pending";
      await this.journal.put(record); // durable before the first provider turn can be started
      let pulseBusy = false;
      progress = setInterval(async () => {
        if (pulseBusy) return;
        pulseBusy = true;
        try {
          const status = await this.request(`/runs/${run.id}/progress`, {
            epoch: this.epoch,
            fence: run.fence,
            claimId: record.claimId,
          });
          if (status.cancelRequested) controller.abort();
        } catch {
          controller.abort();
        } finally {
          pulseBusy = false;
        }
      }, this.progressMs);
      const result = await launch.execute({
        signal: controller.signal,
        onIdentity: async (identity) => {
          record.identity = { ...record.identity, ...identity };
          await this.journal.put(record);
        },
        onRead: async () => {
          if (run.readReceiptProtocol === 1 && run.context?.length)
            await this.request(`/runs/${run.id}/read`, {
              epoch: this.epoch,
              fence: run.fence,
              claimId: record.claimId,
              messageIds: run.context.map((message) => message.id),
            }).catch(() => {});
        },
        onTool: async ({ tool, args, callId }) => {
          if (controller.signal.aborted) throw new Error("Stopped");
          const result = await this.request(`/runs/${run.id}/tools`, {
            epoch: this.epoch,
            fence: run.fence,
            claimId: record.claimId,
            eventId: hash(run.id + ":" + callId),
            tool,
            args,
          });
          if (result.yieldRequired === true)
            setTimeout(() => controller.abort(), 0);
          return result;
        },
      });
      const finish = {
        epoch: this.epoch,
        fence: run.fence,
        claimId: record.claimId,
        eventId: randomUUID(),
        outcome: ["completed", "failed", "stopped"].includes(result?.outcome)
          ? result.outcome
          : "outcome_unknown",
        stopVerified: result?.stopVerified === true,
        turnEndedVerified: result?.turnEndedVerified === true,
        summary:
          typeof result?.summary === "string"
            ? result.summary.slice(0, 16000)
            : "原端没有可核对的结果",
      };
      // Model output cannot supply verification receipts. Only the separately
      // installed local verifier can supply these, after a confirmed work turn.
      if (
        finish.outcome === "completed" &&
        finish.turnEndedVerified &&
        run.verification &&
        typeof launch.verify === "function"
      ) {
        record.phase = "verification_pending";
        record.workResult = {
          outcome: finish.outcome,
          summary: finish.summary,
        };
        record.verificationStartEventId = randomUUID();
        await this.journal.put(record);
        let admitted = false;
        const verified = await launch.verify({
          signal: controller.signal,
          onCheckpoint: async (stage) => {
            if (controller.signal.aborted)
              throw Object.assign(new Error("VERIFICATION_ABORTED"), {
                code: "VERIFICATION_ABORTED",
              });
            if (!admitted) {
              const receipt = await this.request(
                `/runs/${run.id}/verification-start`,
                {
                  epoch: this.epoch,
                  fence: run.fence,
                  claimId: record.claimId,
                  eventId: record.verificationStartEventId,
                  verificationId: run.verification.id,
                  profileHash: run.verification.profileHash,
                  policyVersion: run.verification.policyVersion,
                  workTurnEndedVerified: true,
                },
              );
              if (
                !receipt.accepted ||
                receipt.runId !== run.id ||
                receipt.fence !== run.fence ||
                receipt.verificationId !== run.verification.id
              )
                throw Object.assign(
                  new Error("VERIFICATION_START_UNCONFIRMED"),
                  { code: "VERIFICATION_START_UNCONFIRMED" },
                );
              admitted = true;
            } else {
              const status = await this.request(`/runs/${run.id}/progress`, {
                epoch: this.epoch,
                fence: run.fence,
                claimId: record.claimId,
              });
              if (status.cancelRequested) {
                controller.abort();
                throw Object.assign(new Error("VERIFICATION_ABORTED"), {
                  code: "VERIFICATION_ABORTED",
                });
              }
            }
            record.verificationStage = stage.stage;
            await this.journal.put(record);
          },
        });
        finish.verification = verified;
        if (verified?.status === "unknown") {
          finish.outcome = "outcome_unknown";
          finish.stopVerified = false;
          finish.summary = (
            "独立核验进程尚未确认结束，保留原运行待核对。\n" + finish.summary
          ).slice(0, 16000);
        }
      }
      record.finish = finish;
    } catch {
      controller.abort();
      record.finish = {
        epoch: this.epoch,
        fence: run.fence,
        claimId: record.claimId,
        eventId: randomUUID(),
        outcome: "outcome_unknown",
        stopVerified: false,
        summary: acknowledged
          ? "执行结果尚未确认，须核对原端"
          : "启动回执尚未确认，未发起本地执行",
      };
    } finally {
      clearTimeout(deadline);
      clearInterval(progress);
      this.controller = null;
    }
    record.phase = "finish_pending";
    await this.journal.put(record);
    try {
      await this.request(`/runs/${run.id}/finish`, record.finish);
      record.phase = "finished";
      await this.journal.put(record);
    } catch {
      /* recovery re-sends the identical receipt; never replays execution */
    }
  }
}
