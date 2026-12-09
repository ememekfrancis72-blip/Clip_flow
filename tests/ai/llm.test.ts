// Set env BEFORE importing the module. Use dynamic import inside main().
process.env.OPENAI_API_KEY = "sk-test-mock";
process.env.OPENAI_BASE_URL = "http://mock.local/v1";
process.env.OPENAI_MODEL = "mock-model";

async function main() {
  const { runAiAnalysis } = await import("../../lib/ai-agent");

  function assert(cond: boolean, msg: string) {
    if (!cond) throw new Error(msg);
  }
  function mkSeg(start: number, end: number, text: string) {
    return { start, end, text };
  }

  const candidate = {
    start: 10,
    end: 40,
    title: "Pricing moment",
    description: "Founder discusses pricing.",
    reason: "Matches pricing request.",
    promptMatch: 92,
    engagement: 80,
    emotional: 60,
    storytelling: 70,
    hook: 75,
    context: 85,
    visual: 50,
  };

  const originalFetch = global.fetch;
  global.fetch = (async () => {
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ candidates: [candidate] }) } }],
        usage: { total_tokens: 123 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const segments: any[] = [];
    for (let i = 0; i < 20; i++) segments.push(mkSeg(i * 5, i * 5 + 5, `word ${i}`));
    const transcript = { segments, language: "en", duration: 100 };
    const result = await (runAiAnalysis as any)({
      transcript,
      duration: 100,
      settings: {
        prompt: "pricing moments",
        durationRange: "30-60",
        clipCount: 5,
        selectionPreference: "balanced",
        aspectRatio: "9:16",
        quickCategories: [],
      },
    });
    assert(result.candidates.length >= 1, "should produce at least one candidate");
    assert(result.candidates[0].title === "Pricing moment", "title preserved");
    assert(result.tokenUsage >= 123, "token usage captured");
    assert(result.model === "mock-model", "model captured");
    console.log("PASS mocked LLM runAiAnalysis");
  } catch (e) {
    console.error("FAIL", e);
    process.exitCode = 1;
  } finally {
    global.fetch = originalFetch;
  }
}

main().catch((e) => {
  console.error("FAIL", e);
  process.exit(1);
});
