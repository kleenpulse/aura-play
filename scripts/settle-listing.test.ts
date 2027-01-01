// Where the backend had to guess which folders hold something to play, the page
// shows the guess, asks again, and shows the answer.
import { describe, expect, test } from "bun:test";
import { settleListing } from "../src/utils/settleListing";
import { stubInvoke } from "./tauri-stub";

const sent: Record<string, unknown>[] = [];
stubInvoke(async (_command, args) => void sent.push(args));
const { libraryApi } = await import("../src/utils/library");

describe("a listing that may be wrong", () => {
  const guess = { unsure: true };

  test("is asked for again, and the settled one takes its place", async () => {
    const shown: string[] = [];
    await settleListing(guess, async () => "settled", (list) => shown.push(list), () => true);
    expect(shown).toEqual(["settled"]);
  });

  test("a sure one is not asked for twice", async () => {
    let asked = 0;
    await settleListing({ unsure: false }, async () => ++asked, () => {}, () => true);
    expect(asked).toBe(0);
  });

  test("an answer that comes after the viewer has left is dropped", async () => {
    const shown: string[] = [];
    let here = true;
    const answer = Promise.withResolvers<string>();
    const settling = settleListing(guess, () => answer.promise, (list) => shown.push(list), () => here);
    here = false;
    answer.resolve("settled");
    await settling;
    expect(shown).toEqual([]);
  });

  test("the guess stays when the second look fails", async () => {
    const shown: string[] = [];
    await settleListing(guess, () => Promise.reject("the drive is gone"), (list: string) => shown.push(list), () => true);
    expect(shown).toEqual([]);
  });
});

test("a page asks for the quick look unless it says otherwise", async () => {
  await libraryApi.list("D:\\Films", "videos");
  await libraryApi.list("D:\\Films", "videos", false, true);
  expect(sent).toEqual([
    { path: "D:\\Films", section: "videos", markSeen: true, thorough: false },
    { path: "D:\\Films", section: "videos", markSeen: false, thorough: true },
  ]);
});
