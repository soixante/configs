// Projets: a project-first Herdr. One mod, three roles (props.role):
//   board  → left column: projects + alerts (also syncs and polls)
//   panel  → right column: the active project's card
//   jump   → Cmd G dialog (props.mode: projects | create | move | conversation)
import { View } from "gpui-kit";
import { props, nextCommand, checking } from "herdr";
import { boardInit, boardRender, boardCommand } from "./board.js";
import { panelInit, panelRender, panelClose } from "./panel.js";
import { jumpInit, jumpRender, jumpCommand, jumpClose } from "./jump.js";
import { createInit, createRender } from "./create.js";

export default class Projets extends View {
  init(_props, cx) {
    this.role = props()?.role ?? "board";
    if (this.role === "jump" && props()?.mode === "create") this.role = "create";
    if (this.role === "create") createInit(this, cx);
    else if (this.role === "jump") jumpInit(this, cx);
    else if (this.role === "panel") panelInit(this, cx);
    else boardInit(this, cx);
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (this.role === "board") boardCommand(this, command, cx);
        else if (this.role === "jump") jumpCommand(this, command, cx);
        else if (command === "focus") cx.notify();
      }
    });
  }

  async close() {
    if (this.role === "panel") panelClose(this);
    if (this.role === "jump" || this.role === "create") jumpClose();
  }

  render(cx) {
    if (this.role === "create") return createRender(this, cx);
    if (this.role === "jump") return jumpRender(this, cx);
    if (this.role === "panel") return panelRender(this, cx);
    return boardRender(this, cx);
  }
}
