import type { Segment } from "../../lib/types";

/**
 * Hand-labelled fixtures for the moment-detection harness.
 *
 * Each fixture is a short, realistic transcript with one window a human editor
 * would actually cut: a hook, one idea, and an ending. These are curated smoke
 * tests for the heuristic scorer — they prove it picks coherent, in-range,
 * non-overlapping windows and does not regress. They are far too small to be a
 * quality benchmark, and they say nothing about the LLM engine.
 */
export type Fixture = {
  id: string;
  note: string;
  duration: number;
  segments: Segment[];
  best: Array<{ start: number; end: number; label: string }>;
};

export const FIXTURES: Fixture[] = [
  {
    id: "money-habit",
    note: "Talking-head advice: filler intro, then the rule and its result.",
    duration: 74,
    segments: [
      { start: 0, end: 5.2, text: "Okay so today I want to talk about money and I have got a lot of thoughts." },
      { start: 5.4, end: 10.8, text: "Before we get into it, quick reminder to subscribe and hit the bell if you like this stuff." },
      { start: 11, end: 16.4, text: "I used to think saving was just about discipline and willpower, you know?" },
      { start: 16.6, end: 22, text: "I tried budgeting apps for two years and every single one of them failed me." },
      { start: 22.2, end: 27.6, text: "Then I found one rule and it changed everything about how I handle money." },
      { start: 27.8, end: 33.4, text: "Most people save whatever is left at the end of the month. That is backwards." },
      { start: 33.6, end: 39.2, text: "The rule is simple. You pay yourself first, the day you get paid, automatically." },
      { start: 39.4, end: 45, text: "I set up a transfer of 18 percent of every paycheck before I pay a single bill." },
      { start: 45.2, end: 51, text: "In eleven months I went from zero savings to four thousand dollars without noticing." },
      { start: 51.2, end: 57, text: "Because the money was never in my checking account, I never felt like I lost it." },
      { start: 57.2, end: 62.6, text: "That is the whole trick. It is not discipline, it is removing the decision entirely." },
      { start: 62.8, end: 68.4, text: "So anyway, that is my system. Let me know what you think in the comments." },
      { start: 68.6, end: 74, text: "Next week I am going to talk about investing, which is a whole other mess." },
    ],
    best: [{ start: 27.8, end: 62.6, label: "pay yourself first + the result" }],
  },
  {
    id: "fired-a-client",
    note: "Founder story: setup, crisis, reversal, lesson.",
    duration: 68,
    segments: [
      { start: 0, end: 5, text: "Welcome back to the channel, this is episode forty two of the freelance show." },
      { start: 5.2, end: 10.4, text: "Today's question comes from someone who asked about pricing, but I will get to that." },
      { start: 10.6, end: 16, text: "When I was twenty six I had one client paying forty percent of my income." },
      { start: 16.2, end: 21.6, text: "Everyone told me that was great, that I was lucky to have a whale." },
      { start: 21.8, end: 27.4, text: "Then they missed an invoice for the third month in a row and I emailed them." },
      { start: 27.6, end: 33.2, text: "They replied with a six page contract and a threat to sue me for breach." },
      { start: 33.4, end: 39, text: "I had ninety dollars in my account and a lawyer telling me to settle quietly." },
      { start: 39.2, end: 44.8, text: "Instead I called the client, recorded the call, and said I am ending the contract." },
      { start: 45, end: 50.6, text: "They paid the invoice in two days because they were more scared than I was." },
      { start: 50.8, end: 56.4, text: "The lesson is not to be brave. The lesson is to never let one client own you." },
      { start: 56.6, end: 62, text: "Now I cap every client at twenty percent of my revenue and I sleep fine." },
      { start: 62.2, end: 68, text: "Anyway, back to that pricing question. The answer is that it depends." },
    ],
    best: [{ start: 16.2, end: 56.4, label: "the client crisis and the lesson" }],
  },
  {
    id: "render-time",
    note: "Tutorial: two concrete fixes and the payoff, with small talk on both sides.",
    duration: 66.4,
    segments: [
      { start: 0, end: 4.8, text: "Alright, quick video today about render times, since a few of you asked." },
      { start: 5, end: 10.2, text: "My exports used to take forty minutes, and I just accepted that as normal." },
      { start: 10.4, end: 15.8, text: "The first fix was embarrassingly simple. I stopped exporting at four K." },
      { start: 16, end: 21.4, text: "Nobody watches my videos at four K. They watch on a phone on the bus." },
      { start: 21.6, end: 27, text: "Dropping to 1080p cut render time from forty minutes to eleven." },
      { start: 27.2, end: 32.6, text: "The second fix was captions. I was burning them in with a slow filter chain." },
      { start: 32.8, end: 38.4, text: "Now I build the subtitle file once and burn it in the same pass as the resize." },
      { start: 38.6, end: 44, text: "That alone saved another three minutes per video, every single week." },
      { start: 44.2, end: 49.6, text: "Total time saved is about twenty nine minutes per export, times four a week." },
      { start: 49.8, end: 55.2, text: "That is roughly eight hours a month I got back for scripting." },
      { start: 55.4, end: 60.8, text: "If you want the exact command I use, it is in the description below." },
      { start: 61, end: 66.4, text: "Thanks for watching, and I will see you in the next one." },
    ],
    best: [{ start: 10.4, end: 55.2, label: "the two fixes and the time saved" }],
  },
];
