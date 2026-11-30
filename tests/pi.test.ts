import { describe, expect, it } from "vitest";
import {
  fauxAssistantMessage, fauxProvider, fauxToolCall, InMemoryCredentialStore,
} from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { createPiEvaluator } from "../server/evaluator.js";
import { topics } from "../server/catalog.js";

const feedback = JSON.stringify({
  score: 88, correctPoints: ["同步代码先执行"], missingPoints: ["计时器最小延迟"], misconceptions: [],
  explanation: "主要顺序正确。", sourceIds: ["mdn-microtasks"],
});

async function setup() {
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(), modelsPath: null,
    refreshOnCreate: false, allowModelNetwork: false,
  });
  const faux = fauxProvider({ provider: "pai-test", models: [{ id: "review-model" }], tokensPerSecond: Infinity });
  runtime.registerNativeProvider(faux.provider);
  return { evaluator: createPiEvaluator(runtime, "pai-test", "review-model"), faux };
}

describe("real Pi SDK integration with a local scripted model", () => {
  it("runs a tool loop with only the reference tool and returns validated feedback", async () => {
    const { evaluator, faux } = await setup();
    let inspected = false;
    faux.setResponses([
      (context) => {
        const serialized = JSON.stringify(context);
        expect(serialized).toContain("get_review_reference");
        expect(serialized).not.toContain('"name":"bash"');
        expect(serialized).not.toContain('"name":"write"');
        inspected = true;
        return fauxAssistantMessage([fauxToolCall("get_review_reference", {})], { stopReason: "toolUse" });
      },
      (context) => {
        expect(JSON.stringify(context)).toContain("mdn-microtasks");
        return fauxAssistantMessage(feedback);
      },
    ]);
    expect((await evaluator.evaluate(topics[0], "A D C B")).score).toBe(88);
    expect(inspected).toBe(true);
    expect(faux.state.callCount).toBe(2);
  });
  it("retries invalid structured output once", async () => {
    const { evaluator, faux } = await setup();
    faux.setResponses([fauxAssistantMessage("not JSON"), fauxAssistantMessage(feedback)]);
    expect((await evaluator.evaluate(topics[0], "A D C B")).score).toBe(88);
    expect(faux.state.callCount).toBe(2);
  });
  it("rejects invalid citations after the bounded retry", async () => {
    const { evaluator, faux } = await setup();
    faux.setResponses([fauxAssistantMessage("{}"), fauxAssistantMessage("{}")]);
    await expect(evaluator.evaluate(topics[0], "A D C B")).rejects.toThrow("格式或引用无效");
    expect(faux.state.callCount).toBe(2);
  });
  it("surfaces provider errors without pretending they are scores", async () => {
    const { evaluator, faux } = await setup();
    faux.setResponses([fauxAssistantMessage("", { stopReason: "error", errorMessage: "Test provider failure" })]);
    await expect(evaluator.evaluate(topics[0], "answer")).rejects.toThrow("模型请求失败");
  });
  it("stops an endless tool loop at the six-turn boundary", async () => {
    const { evaluator, faux } = await setup();
    faux.setResponses(Array.from({ length: 10 }, () =>
      fauxAssistantMessage([fauxToolCall("get_review_reference", {})], { stopReason: "toolUse" })));
    await expect(evaluator.evaluate(topics[0], "answer")).rejects.toThrow("轮数限制");
    expect(faux.state.callCount).toBe(6);
  });
});
