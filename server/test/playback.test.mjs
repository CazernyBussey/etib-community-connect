import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";

function playbackHarness({ supported = true, voices = [], audio = null, audioSession = {} } = {}) {
  const source = fs.readFileSync(new URL("../../public/script.js", import.meta.url), "utf8");
  const utterances = [], timers = new Map();
  let nextTimer = 0, cancellations = 0;
  class SpeechSynthesisUtterance { constructor(text) { this.text = text; } }
  const synth = {
    paused: false,
    getVoices: () => voices,
    speak(utterance) { utterances.push(utterance); },
    cancel() { cancellations++; },
    resume() { this.paused = false; }
  };
  const context = vm.createContext({
    navigator: { audioSession }, document: { getElementById: () => audio },
    window: { speechSynthesis: synth }, speechSupported: supported, SpeechSynthesisUtterance,
    setTimeout(fn) { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
    statusMessage(node, message) { node.textContent = message; }
  });
  const start = source.indexOf("  let activeAudio = null;");
  const end = source.indexOf("  function quickContactActionLinks", start);
  vm.runInContext(source.slice(start, end), context);
  return { context, utterances, synth, timers, get cancellations() { return cancellations; } };
}

function buttonHarness(h, business, status) {
  const attrs = new Map(), listeners = new Map();
  const button = { disabled: false, textContent: "Play",
    setAttribute(k,v) { attrs.set(k,v); }, getAttribute(k) { return attrs.get(k); },
    addEventListener(k,fn) { listeners.set(k,fn); },
    click() { listeners.get("click")(); }
  };
  const reset = h.context.bindDescriptionButton(button, () => business, "player", status, "Play", "Pause", { directory: true });
  reset();
  return {button, reset};
}

test("starts device speech immediately and stops via the persistent control", () => {
  const h = playbackHarness(), status = {};
  const {button, reset} = buttonHarness(h, {name:"PRRF", description:"Full description"}, status);
  button.click();
  assert.equal(h.utterances[0].text, "Full description");
  assert.equal(h.utterances[0].lang, "en-US");
  assert.equal(button.textContent, "Pause");
  assert.equal(reset.isPlaying(), true);
  h.utterances[0].onstart();
  assert.equal(h.timers.size, 0);
  button.click();
  assert.equal(button.textContent, "Play");
  assert.equal(reset.isPlaying(), false);
  assert.equal(status.textContent, "Description stopped.");
  assert.equal(h.cancellations, 1);
});

test("reads the full long description in short chunks with the local English voice", () => {
  const voice = { lang: "en-US", localService: true, default: true };
  const h = playbackHarness({ voices: [voice] }), status = {};
  const text = Array.from({length: 140}, (_, i) => `word${i}`).join(" ");
  let finishes = 0;
  h.context.startSpeech(text, "Through Our Eyes", status, {onFinish() { finishes++; }});
  for (let i = 0; i < h.utterances.length; i++) {
    const u = h.utterances[i];
    assert.ok(u.text.length <= 220);
    assert.equal(u.voice, voice);
    u.onstart(); u.onend();
  }
  assert.equal(h.utterances.map(u => u.text).join(" "), text);
  assert.equal(finishes, 1);
  assert.equal(status.textContent, "Description complete.");
});

test("stop and switching listings prevent delayed callbacks from restarting speech", () => {
  const h = playbackHarness(), status = {};
  h.context.startSpeech("First ".repeat(100), "First", status);
  const delayedEnd = h.utterances[0].onend;
  h.context.startSpeech("Second", "Second", status);
  delayedEnd();
  assert.equal(h.utterances.length, 2);
  assert.match(status.textContent, /Second/);
  h.context.cancelPlayback();
  assert.equal(h.utterances[1].onend, null);
  assert.equal(h.timers.size, 0);
});

test("unsupported speech and device startup failures reset playback controls", () => {
  const unsupported = playbackHarness({supported:false}), status = {};
  const business = {name:"PRRF",description:"Description"};
  const a = buttonHarness(unsupported,business,status);
  a.button.click();
  assert.match(status.textContent, /not supported/);
  assert.equal(a.button.textContent,"Play");
  const h = playbackHarness();
  const b = buttonHarness(h,business,status);
  b.button.click();
  [...h.timers.values()][0]();
  assert.match(status.textContent, /did not start/);
  assert.equal(b.button.textContent,"Play");
  assert.equal(b.reset.isPlaying(),false);
});

test("hosted audio uses native playback and pause resumes without changing volume", async () => {
  let pauses = 0, plays = 0;
  const player = {currentTime:0, volume:1, ended:false, paused:true,
    play() { plays++; this.paused=false; this.onplaying(); return Promise.resolve(); },
    pause() { pauses++; this.paused=true; }
  };
  const audioSession = {};
  const h = playbackHarness({supported:false,audio:player,audioSession}), status = {};
  const {button,reset} = buttonHarness(h,{name:"PRRF",description:"Description",descriptionAudio:"/audio/test.mp3"},status);
  button.click();
  assert.match(status.textContent, /Playing description for PRRF/);
  assert.equal(button.textContent,"Pause");
  assert.equal(audioSession.type,undefined);
  assert.equal(player.volume,1);
  player.currentTime=17;
  button.click();
  assert.equal(pauses,1);
  assert.equal(player.currentTime,17);
  assert.equal(button.textContent,"Play");
  button.click();
  assert.equal(plays,2);
  assert.equal(player.currentTime,17);
  assert.equal(reset.isPlaying(),true);
  player.onended();
  assert.equal(button.textContent,"Play");
  assert.equal(player.currentTime,0);
  assert.equal(h.utterances.length,0);
});

test("audio rejection gives an actionable alternative and clears controls", async () => {
  const player={currentTime:0,play(){return Promise.reject(new Error("blocked"));},pause(){}};
  const h=playbackHarness({supported:false,audio:player}),status={};
  const {button,reset}=buttonHarness(h,{name:"PRRF",descriptionAudio:"/audio/test.mp3"},status);
  button.click();
  await Promise.resolve();
  assert.match(status.textContent,/Open description audio link/);
  assert.equal(button.textContent,"Play");
  assert.equal(reset.isPlaying(),false);
});

test("recordings are only used when they match the current description", () => {
  const {context} = playbackHarness();
  assert.equal(context.descriptionAudioUrl({description:"New",descriptionAudio:{text:"Old",url:"/audio/test.mp3"}}),null);
  assert.equal(context.descriptionAudioUrl({description:"New",descriptionAudio:{text:"New",url:"/audio/test.mp3"}}),"/audio/test.mp3");
  assert.equal(context.descriptionAudioUrl({descriptionAudio:"https://external.example/audio.mp3"}),null);
});
