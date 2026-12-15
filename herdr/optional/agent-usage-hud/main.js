import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, appHome, checking, theme, window as appWindow } from "herdr";
import { PROVIDERS, mainWindow, percent, resetLabel, measurementLabel } from "./presentation.js";

export default class AgentUsageHUD extends View {
  init(_props, cx) {
    this.data = {};
    this.rows = 80;
    this.loading = false;
    this.lastRefresh = 0;
    this.error = false;
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(30000, cx => {
      if (appWindow()?.visible) this.refresh(cx);
    });
  }

  refresh(cx) {
    if (this.loading || checking()) return;
    this.loading = true;
    this.lastRefresh = Date.now();
    cx.spawn(async cx => {
      try {
        const result = await exec("/usr/bin/python3", [appHome() + "/mods/agent-usage-hud/collect.py"], { timeout: 10000 });
        if (result.code !== 0) throw new Error("collector failed");
        this.data = JSON.parse(result.stdout);
        this.error = false;
      } catch { this.error = true; }
      this.loading = false;
      cx.notify();
    });
  }

  bar(provider, now) {
    const t = theme();
    const snapshot = this.data[provider.source];
    const quota = mainWindow(snapshot, now, provider.minutes);
    const filled = quota ? Math.ceil(this.rows * quota.used / 100) : 0;
    const details = [provider.name, quota ? `${percent(quota.used)} % used · ${quota.label}` : "Waiting for a measurement",
      quota ? resetLabel(quota.resetsAt, now) : null, measurementLabel(snapshot, now),
      this.error ? "Read interrupted · last measurement kept" : null].filter(Boolean).join("\n");
    return v_flex().id(`usage-bar-${provider.id}`).w(6).h_full().min_h(0).flex_none().justify_between()
      .tooltip(details).accessibility_label(details)
      .children(Array.from({ length: this.rows }, (_, index) => div().size(6).flex_none()
        .bg(index >= this.rows - filled ? provider.color : t.border)));
  }

  render(cx) {
    if (!checking() && appWindow()?.visible && !this.loading && Date.now() - this.lastRefresh > 30000) this.refresh(cx);
    const now = Date.now() / 1000;
    return h_flex().id("usage-rail").size_full().min_h(0).px(5).py(8).gap(4).justify_center().bg(theme().canvas)
      .on_size_change((size, cx) => {
        const rows = Math.max(1, Math.floor((size.height - 16 + 3) / 9));
        if (rows !== this.rows) { this.rows = rows; cx.notify(); }
      })
      .children(PROVIDERS.map(provider => this.bar(provider, now)));
  }
}
