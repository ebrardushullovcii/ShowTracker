import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";

// The test loader compiles JSX to React.createElement.
globalThis.React = React;

test("on the web a notice lies in <body>, above every drawer and dialog", async () => {
  const { NoticeLayer } = await import("../components/NoticeLayer.web.tsx");
  assert.equal(NoticeLayer({ children: "Undo" }), null, "nothing to put it in while rendering on the server");
  const body = { nodeType: 1 };
  globalThis.document = { body };
  try {
    const portal = NoticeLayer({ children: "Undo" });
    assert.equal(portal.containerInfo, body);
    const { style, children } = portal.children.props;
    assert.equal(children, "Undo");
    assert.equal(style.position, "fixed");
    assert.equal(style.height, 0, "takes no clicks meant for the page");

    const drawers = Number(/SHEET_Z_INDEX = (\d+)/.exec(readFileSync(new URL("../components/Sheet.web.tsx", import.meta.url), "utf8"))[1]);
    const dialogs = Number(/zIndex: (\d+)/.exec(readFileSync(new URL("../node_modules/react-native-web/dist/exports/Modal/ModalAnimation.js", import.meta.url), "utf8"))[1]);
    assert.ok(style.zIndex > drawers + 100 && style.zIndex > dialogs);
  } finally {
    delete globalThis.document;
  }
});
