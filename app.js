import { Chord, Note, Scale, note, transpose } from "@tonaljs/tonal";
import * as Tone from "tone";
import {
  isNativePlatform,
  onAppResume,
  platform,
  startNativeTilt,
  stopNativeTilt
} from "./native-bridge.js";

const appState = {
  isAudioStarted: false,
  root: "C",
  scaleType: "major",
  synth: null,
  reverb: null,
  chordVoice: "triangle", // "triangle" | "pad" | "epiano" | "organ"
  modifiers: {
    dominant: false,   // 'd' key
    minor: false,      // '-' key
    diminished: false, // 'o' key
    majorSixth: false, // 's' key
    augmented: false,   // '+' key
    majorSeventh: false, // '9' or 'm' key
    halfDiminished: false, // 'c' or 'Backspace'
    major: false, // 'Enter'
    minorSeventh: false, // 's' key
    minorSix: false // 'x' key
  },
  lastVoicing: null,
  activeVoicings: {},
  thereminSynth: null,
  physicalModifiers: new Set(), // Keys physically held down
  modReleaseTimeout: null,
  pendingChordStarts: {},
  voiceLeadingEnabled: true,
  chordMode: "hold", // "hold" | "arpeggiate" | "strum"
  bpm: 120,
  activePatterns: {}, // degreeIndex -> { notes, timerId, step, direction, nextTime }
  lastGridAnchorTime: null, // AudioContext time of last pattern beat origin
  lastChordEventTime: null, // AudioContext time of last chord trigger/release
  leftHanded: false,
  mobileThereminEnabled: false,
  midiEnabled: false
};

// modifier keys
const majorModifiers = ["q", "Q", "Enter"];
const minorModifiers = ["w", "W", "-"];
const dominantModifiers = ["e", "E", "/"];

const minorSeventhModifiers = ["s", "S", "Backspace"];
const majorSeventhModifiers = ["a", "A", "9"];
const diminishedModifiers = ["d", "D", "*"];

const augmentedModifiers = ["v", "V", "+"];
const halfDiminishedModifiers = ["c", "C", "Escape", "NumLock", "Tab"];

const rootShiftDownModifiers = ["f", "F", "0"];
const rootShiftUpModifiers = ["r", "R", "."];
const majorSixthModifiers = ["z", "Z", "8"];
const minorSixModifiers = ["x", "X"];

const KEY_ORDER = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

// Theremin Constants
const THEREMIN_MIN_FREQ = 130.81; // C3
const THEREMIN_MAX_FREQ = 1046.50; // C6
const THEREMIN_SEMITONES = 36; // 3 Octaves

// Varied Tints for Keys 1-7 (Spectrum)
const CHORD_TINTS = [
  "#d62828", // 1: Red
  "#f77f00", // 2: Orange
  "#fcbf49", // 3: Yellow
  "#206a5d", // 4: Green
  "#003049", // 5: Navy/Blue
  "#5e60ce", // 6: Indigo
  "#bc4749"  // 7: Rose/Pink
];
const chordTint = document.getElementById("chord-tint");

// Background Effect
const bgEffect = document.getElementById("background-fx");
let isBgFlipped = false;

// Helper: Toggle Background Effect
function toggleBgEffect(isActive) {
  if (!bgEffect) return;

  if (isActive) {
    // Randomly select image
    const bgImages = ['howl.gif', 'ghost.gif', 'owlman.gif', 'whale.gif'];
    const randomImage = bgImages[Math.floor(Math.random() * bgImages.length)];

    // RESTART ANIMATION HACK
    // Toggle background-image to 'none' and back to force restart
    bgEffect.style.backgroundImage = 'none';
    void bgEffect.offsetWidth; // Force Reflow
    bgEffect.style.backgroundImage = `url('images/${randomImage}')`;

    bgEffect.classList.add("active");
    // Flip on new attack
    isBgFlipped = !isBgFlipped;
    if (isBgFlipped) {
      bgEffect.classList.add("flipped");
    } else {
      bgEffect.classList.remove("flipped");
    }
  } else {
    bgEffect.classList.remove("active");
  }
}

const VOICE_LABELS = {
  triangle: "Triangle",
  pad: "Warm Pad",
  epiano: "E-Piano",
  organ: "Organ"
};

function createChordSynth(voiceId, destination) {
  switch (voiceId) {
    case "pad":
      return new Tone.PolySynth(Tone.Synth, {
        maxPolyphony: 32,
        oscillator: { type: "sine" },
        volume: -12,
        envelope: {
          attack: 0.25,
          decay: 0.3,
          sustain: 0.7,
          release: 1.4
        }
      }).connect(destination);

    case "epiano":
      return new Tone.PolySynth(Tone.FMSynth, {
        maxPolyphony: 24,
        harmonicity: 2,
        modulationIndex: 1.2,
        oscillator: { type: "sine" },
        modulation: { type: "triangle" },
        volume: -12,
        envelope: {
          attack: 0.01,
          decay: 0.6,
          sustain: 0.25,
          release: 0.9
        },
        modulationEnvelope: {
          attack: 0.01,
          decay: 0.25,
          sustain: 0.1,
          release: 0.4
        }
      }).connect(destination);

    case "organ":
      return new Tone.PolySynth(Tone.Synth, {
        maxPolyphony: 32,
        oscillator: {
          type: "custom",
          partials: [1, 0.55, 0.35, 0.18, 0.08]
        },
        volume: -16,
        envelope: {
          attack: 0.01,
          decay: 0.05,
          sustain: 0.85,
          release: 0.15
        }
      }).connect(destination);

    case "triangle":
    default:
      return new Tone.PolySynth(Tone.Synth, {
        maxPolyphony: 32,
        oscillator: { type: "triangle" },
        volume: -14,
        envelope: {
          attack: 0.02,
          decay: 0.1,
          sustain: 0.3,
          release: 0.8
        }
      }).connect(destination);
  }
}

// Initialize Synth
function initAudio() {
  if (appState.isAudioStarted) return;

  // Pixel 6a / WebView 159 opens a 2ms AAudio LL MMAP burst with "interactive"/"balanced";
  // request an explicit 40ms buffer on Android to prevent buffer underrun crackle.
  if (platform === "android") {
    Tone.setContext(new Tone.Context({ latencyHint: 0.04, lookAhead: 0.05 }));
  }

  // Gentle compressor + headroom instead of brick-wall Limiter (1ms/10ms Limiter distorts chord attacks)
  const masterGain = new Tone.Gain(0.8).toDestination();
  const compressor = new Tone.Compressor({
    threshold: -12,
    ratio: 3,
    attack: 0.01,
    release: 0.15,
    knee: 12
  }).connect(masterGain);

  // Original convolution reverb with balanced wet/dry mix (single path, no double-sum clipping)
  appState.reverb = new Tone.Reverb({
    decay: 1.5,
    wet: 0.45
  }).connect(compressor);

  appState.synth = createChordSynth(appState.chordVoice, appState.reverb);

  // Initialize Theremin Synth (MonoSynth with visual portamento)
  appState.thereminSynth = new Tone.MonoSynth({
    volume: -4,
    oscillator: { type: "sine" },
    envelope: { attack: 0.05, release: 0.15 },
    portamento: 0.05 // Glide amount
  }).connect(appState.reverb);

  console.log("Audio Initialized");

  // Handle Motion Permission for iOS 13+ (web/Safari only; native uses CoreMotion)
  if (
    !isNativePlatform &&
    typeof DeviceOrientationEvent !== 'undefined' &&
    typeof DeviceOrientationEvent.requestPermission === 'function'
  ) {
    DeviceOrientationEvent.requestPermission()
      .then(permission => {
        if (permission === 'granted') {
          console.log("Motion permission granted");
        } else {
          console.warn("Motion permission denied");
        }
      })
      .catch(err => {
        console.error("Error requesting motion permission during initAudio:", err);
      });
  }

  appState.isAudioStarted = true;
  updateInteractionState();
  document.getElementById("start-audio").style.display = 'none';
  document.getElementById("chord-info-container").style.display = 'block';
  Tone.start().catch(err => {
    console.warn("Tone.start deferred until user gesture:", err);
  });

  initMIDI();
}

// Helper to map quality to display string
function getQualityName(qualitySymbol, baseName) {
  if (!qualitySymbol) return baseName;

  // Map Tonal/Internal symbols to Helper text
  switch (qualitySymbol) {
    case "7": return "Dominant 7th";
    case "m": return "Minor Triad";
    case "dim7": return "Diminished 7th";
    case "6": return "Major 6th";
    case "7#5": return "Aug 7";
    case "maj7": return "Maj 7";
    case "m7b5": return "m7b5";
    case "m7": return "Min 7";
    case "m6": return "Minor 6th";
    case "M": return "Major";
    default: return baseName; // Fallback
  }
}

// Theory Logic
function getScaleChords(root, scaleType) {
  // Get scale notes:
  const scale = Scale.get(`${root} ${scaleType}`);
  const notes = scale.notes;

  // We only need the note names now, voicing is handled later
  const chords = notes.map((rootNote, index) => {
    // Build a triad from 1, 3, 5 relative to this root within the scale
    // Indices in 'notes': i, i+2, i+4
    // Wrap around logic for indices
    const indices = [0, 2, 4].map(interval => (index + interval) % 7);
    const chordNotes = indices.map(i => notes[i]);

    // Detect chord name
    const detected = Chord.detect(chordNotes);
    let name = detected.length > 0 ? detected[0] : "";

    // Custom Diatonic Naming (ignoring Tonal's complex output)
    let displayName = name;
    // Major scale degrees: 1(Maj), 2(min), 3(min), 4(Maj), 5(Maj), 6(min), 7(dim)
    // We can infer from the intervals or just hardcode for Major scale for now?
    // Let's use Tonal's detection to check "m", "dim", etc in the detected name
    // Or just look at intervals. 
    // Triads: [1P, 3M, 5P] -> Major, [1P, 3m, 5P] -> Minor, [1P, 3m, 5d] -> Dim

    // Simple Heuristic for Diatonic Triads
    const rootN = Note.get(chordNotes[0]);
    const thirdN = Note.get(chordNotes[1]);
    const fifthN = Note.get(chordNotes[2]);
    const thirdInt = Note.distance(chordNotes[0], chordNotes[1]); // e.g. "3M" or "3m"
    const fifthInt = Note.distance(chordNotes[0], chordNotes[2]); // e.g. "5P" or "5d"

    if (thirdInt === "3M" && fifthInt === "5P") displayName = "Major Triad";
    else if (thirdInt === "3m" && fifthInt === "5P") displayName = "Minor Triad";
    else if (thirdInt === "3m" && fifthInt === "5d") displayName = "Diminished Triad";
    else if (thirdInt === "3M" && fifthInt === "5A") displayName = "Augmented Triad";

    // Construct full display name e.g. "C Major Triad"
    displayName = `${rootNote} ${displayName}`;

    return {
      degree: index + 1,
      root: rootNote,
      notes: chordNotes,
      thirdInt,
      fifthInt,
      // playNotes will be calculated dynamically for voice leading
      name: name,
      displayName: displayName,
      type: "diatonic"
    };
  });

  return chords;
}

function getChordWithModifiers(degreeIndex, baseChord) {
  // 1-based degree:
  const degree = degreeIndex + 1;

  // 1. Calculate Effective Root (Handle Transposition)
  let effectiveRoot = baseChord.root;
  let interval = null;

  if (appState.modifiers.rootShiftDown) interval = "-2m"; // Down minor second (semitone)
  else if (appState.modifiers.rootShiftUp) interval = "2m"; // Up minor second

  if (interval) {
    effectiveRoot = transpose(baseChord.root, interval);
  }

  // 2. Determine Quality Overrides
  let quality = null;

  // Logic:
  // Minor + Dominant -> m7
  if (appState.modifiers.minor && appState.modifiers.dominant) quality = "m7";
  // Minor + Major 6th -> m6
  else if (appState.modifiers.minor && appState.modifiers.majorSixth) quality = "m6";
  // Dominant -> 7 (Dominant 7th)
  else if (appState.modifiers.dominant) quality = "7";
  // Minor -> m (Minor Triad)
  else if (appState.modifiers.minor) quality = "m";
  // Diminished -> dim7 (Diminished 7th)
  else if (appState.modifiers.diminished) quality = "dim7";
  // Major 6th -> 6
  else if (appState.modifiers.majorSixth) quality = "6";
  // Augmented -> 7#5 (Augmented 7th)
  else if (appState.modifiers.augmented) quality = "7#5";
  // Major 7th -> maj7
  else if (appState.modifiers.majorSeventh) quality = "maj7";
  // Half-Diminished -> m7b5
  else if (appState.modifiers.halfDiminished) quality = "m7b5";
  // Minor 7th -> m7
  else if (appState.modifiers.minorSeventh) quality = "m7";
  // Minor 6th -> m6
  else if (appState.modifiers.minorSix) quality = "m6";
  // Major Triad -> M
  else if (appState.modifiers.major) quality = "M";

  // 3. Construct New Chord
  // Case A: Quality Override exists -> Generate completely new chord from effectiveRoot
  // 3. Construct New Chord
  // Case A: Quality Override exists -> Generate completely new chord from effectiveRoot
  if (quality) {
    const newChord = Chord.get(`${effectiveRoot}${quality}`);
    const displayQual = getQualityName(quality, "");

    return {
      ...baseChord,
      root: effectiveRoot,
      notes: newChord.notes,
      name: newChord.name,
      displayName: `${effectiveRoot} ${displayQual}`,
      type: "override"
    };
  }

  // Case B: No Quality Override, but Root Override exists -> Transpose existing chord notes
  if (interval) {
    const newNotes = baseChord.notes.map(n => transpose(n, interval));
    const detected = Chord.detect(newNotes);
    const name = detected.length > 0 ? detected[0] : "";

    // Preserve the original diatonic quality name but with new root
    // baseChord.displayName format is "Root Quality blah"
    // We need to swap the root.
    const parts = baseChord.displayName.split(" ");
    parts[0] = effectiveRoot;
    const newDisplay = parts.join(" ");

    return {
      ...baseChord,
      root: effectiveRoot,
      notes: newNotes,
      name: name,
      displayName: newDisplay,
      type: "transposed"
    };
  }

  // Case C: No changes
  return baseChord;
}

// Helper: Update Tint
function updateTint(degreeIndex) {
  if (!chordTint) return;

  if (degreeIndex !== null && degreeIndex >= 0 && degreeIndex < CHORD_TINTS.length) {
    chordTint.style.backgroundColor = CHORD_TINTS[degreeIndex];
    chordTint.classList.add("active");
  } else {
    // Check if chords are still playing?
    // In stopChord we will check this.
    chordTint.classList.remove("active");
  }
}

// Sort voicing ascending by MIDI pitch for arpeggiate / strum
function sortVoicingByPitch(voicing) {
  return [...voicing].sort((a, b) => note(a).midi - note(b).midi);
}

function getBeatSeconds() {
  const bpm = Math.max(40, Math.min(240, appState.bpm || 120));
  return 60 / bpm;
}

const SCHEDULER_INTERVAL_MS = 25;
const SCHEDULE_AHEAD_SECONDS = 0.1;
const QUANTIZE_WINDOW_SECONDS = 1.0;

// Quantize start time to the next grid boundary if another chord occurred within 1s
function getQuantizedStartTime(stepSeconds) {
  const now = Tone.now();
  const hasRecentChord =
    appState.lastChordEventTime !== null &&
    now - appState.lastChordEventTime <= QUANTIZE_WINDOW_SECONDS;

  if (hasRecentChord && appState.lastGridAnchorTime !== null && stepSeconds > 0) {
    const elapsed = Math.max(0, now - appState.lastGridAnchorTime);
    const stepsPassed = Math.ceil(elapsed / stepSeconds);
    const nextBeat = appState.lastGridAnchorTime + stepsPassed * stepSeconds;
    // Avoid double-scheduling right on top of the current instant
    return nextBeat < now + 0.005 ? nextBeat + stepSeconds : nextBeat;
  }

  // Fresh start (no chord within the last 1s): anchor the beat grid to now
  appState.lastGridAnchorTime = now + 0.01;
  return appState.lastGridAnchorTime;
}

function stopChordPattern(degreeIndex) {
  const pattern = appState.activePatterns[degreeIndex];
  if (!pattern) return;
  if (pattern.timerId) {
    clearInterval(pattern.timerId);
  }
  delete appState.activePatterns[degreeIndex];
}

function startArpeggiatePattern(degreeIndex, sortedNotes) {
  const existing = appState.activePatterns[degreeIndex];
  if (existing) {
    // Hot-swap notes in place without resetting rhythm
    existing.notes = sortedNotes;
    if (existing.step >= sortedNotes.length) {
      existing.step = Math.max(0, sortedNotes.length - 1);
    }
    return;
  }

  const eighthSeconds = getBeatSeconds() / 2;
  const startTime = getQuantizedStartTime(eighthSeconds);
  const pattern = {
    notes: sortedNotes,
    timerId: null,
    step: 0,
    direction: 1,
    nextTime: startTime
  };
  appState.activePatterns[degreeIndex] = pattern;

  // Drift-free Web Audio lookahead scheduler (immune to JS setTimeout jitter)
  const schedule = () => {
    if (appState.activePatterns[degreeIndex] !== pattern || !appState.synth) return;
    const notes = pattern.notes;
    if (!notes || notes.length === 0) return;

    const now = Tone.now();
    // If main thread stalled badly, resync instead of firing a burst of late notes
    if (pattern.nextTime < now - 0.15) {
      pattern.nextTime = now + 0.01;
    }

    while (pattern.nextTime < now + SCHEDULE_AHEAD_SECONDS) {
      const eighthSeconds = getBeatSeconds() / 2;
      const gateSeconds = eighthSeconds * 0.85;
      const noteToPlay = notes[pattern.step] || notes[0];

      appState.synth.triggerAttackRelease(noteToPlay, gateSeconds, pattern.nextTime);

      if (notes.length > 1) {
        pattern.step += pattern.direction;
        if (pattern.step >= notes.length - 1) {
          pattern.step = notes.length - 1;
          pattern.direction = -1;
        } else if (pattern.step <= 0) {
          pattern.step = 0;
          pattern.direction = 1;
        }
      } else {
        pattern.step = 0;
      }

      pattern.nextTime += eighthSeconds;
    }
  };

  schedule();
  pattern.timerId = setInterval(schedule, SCHEDULER_INTERVAL_MS);
}

function startStrumPattern(degreeIndex, sortedNotes) {
  const existing = appState.activePatterns[degreeIndex];
  if (existing) {
    // Hot-swap notes in place for the next quarter-note strum
    existing.notes = sortedNotes;
    return;
  }

  const beatSeconds = getBeatSeconds();
  const startTime = getQuantizedStartTime(beatSeconds);
  const pattern = {
    notes: sortedNotes,
    timerId: null,
    step: 0,
    direction: 1,
    nextTime: startTime
  };
  appState.activePatterns[degreeIndex] = pattern;

  // Drift-free Web Audio lookahead scheduler (immune to JS setTimeout jitter)
  const schedule = () => {
    if (appState.activePatterns[degreeIndex] !== pattern || !appState.synth) return;
    const notes = pattern.notes;
    if (!notes || notes.length === 0) return;

    const now = Tone.now();
    if (pattern.nextTime < now - 0.15) {
      pattern.nextTime = now + 0.01;
    }

    while (pattern.nextTime < now + SCHEDULE_AHEAD_SECONDS) {
      const beatSeconds = getBeatSeconds();
      const maxStagger = notes.length > 1 ? Math.min(0.025, (beatSeconds * 0.4) / (notes.length - 1)) : 0;

      notes.forEach((n, idx) => {
        appState.synth.triggerAttackRelease(n, beatSeconds * 0.9, pattern.nextTime + idx * maxStagger);
      });

      pattern.nextTime += beatSeconds;
    }
  };

  schedule();
  pattern.timerId = setInterval(schedule, SCHEDULER_INTERVAL_MS);
}

// Start Chord (Attack)
function startChord(degreeIndex) {
  if (!appState.isAudioStarted) return;

  // Apply Sepia Tint
  updateTint(degreeIndex);

  const chords = getScaleChords(appState.root, appState.scaleType);
  let chord = chords[degreeIndex]; // degreeIndex is 0-6
  if (!chord) return;

  // Apply Modifiers
  chord = getChordWithModifiers(degreeIndex, chord);

  // Calculate new notes for the chord
  const targetNotes = chord.notes;
  let nextVoicingNotes;

  if (appState.voiceLeadingEnabled) {
    if (!appState.lastVoicing) {
      appState.lastVoicing = targetNotes.map(n => n + "4");
    }
    let options = generateVoicingOptions(targetNotes, ["3", "4"]);
    const limitMidi = note("C5").midi;
    const validOptions = options.filter(opt => opt.every(n => note(n).midi <= limitMidi));
    const candidates = validOptions.length > 0 ? validOptions : options;
    nextVoicingNotes = getBestVoicing(appState.lastVoicing, candidates);
    appState.lastVoicing = nextVoicingNotes;
  } else {
    nextVoicingNotes = [];
    let currentOctave = 4;
    let prevMidi = -1;
    targetNotes.forEach((n, idx) => {
      let candidateName = n + currentOctave;
      let candidateMidi = note(candidateName).midi;
      if (idx > 0 && candidateMidi <= prevMidi) {
        currentOctave++;
        candidateName = n + currentOctave;
        candidateMidi = note(candidateName).midi;
      }
      nextVoicingNotes.push(candidateName);
      prevMidi = candidateMidi;
    });
    appState.lastVoicing = nextVoicingNotes;
  }

  // Add Bass Note
  const notesObjs = nextVoicingNotes.map(n => note(n));
  notesObjs.sort((a, b) => a.midi - b.midi);
  const lowestOctave = notesObjs[0].oct;
  const bassNote = chord.root + (lowestOctave - 1);
  const fullVoicing = [...nextVoicingNotes, bassNote];
  const simpleVoicing = fullVoicing.map(n => Note.simplify(n));
  const sortedVoicing = sortVoicingByPitch(simpleVoicing);

  if (appState.chordMode === "hold") {
    stopChordPattern(degreeIndex);
    // NOTE DIFFING: Only change what's necessary
    const currentVoicing = appState.activeVoicings[degreeIndex] || [];

    // Find notes to release (in current but not in new)
    const toRelease = currentVoicing.filter(n => !simpleVoicing.includes(n));
    // Find notes to attack (in new but not in current)
    const toAttack = simpleVoicing.filter(n => !currentVoicing.includes(n));

    if (toRelease.length > 0) {
      appState.synth.triggerRelease(toRelease);
    }
    if (toAttack.length > 0) {
      appState.synth.triggerAttack(toAttack);
    }
  } else if (appState.chordMode === "arpeggiate") {
    startArpeggiatePattern(degreeIndex, sortedVoicing);
  } else if (appState.chordMode === "strum") {
    startStrumPattern(degreeIndex, sortedVoicing);
  }

  // Store active voicing and mark chord event time for 1s beat quantization
  appState.activeVoicings[degreeIndex] = simpleVoicing;
  if (Tone.now) {
    appState.lastChordEventTime = Tone.now();
  }

  // UI Update
  updateDisplay(chord, simpleVoicing);
  const keyEl = document.querySelector(`.key[data-note="${degreeIndex + 1}"]`);
  if (keyEl) keyEl.classList.add("active");
  const npBtn = document.querySelector(`.np-btn[data-note="${degreeIndex + 1}"]`);
  if (npBtn) npBtn.classList.add("active");
}

// Stop Chord (Release)
function stopChord(degreeIndex) {
  if (!appState.isAudioStarted) return;

  const hadPattern = Boolean(appState.activePatterns[degreeIndex]);
  stopChordPattern(degreeIndex);

  const notes = appState.activeVoicings[degreeIndex];
  if (notes) {
    if (!hadPattern && appState.synth) {
      appState.synth.triggerRelease(notes);
    }
    delete appState.activeVoicings[degreeIndex];
    if (Tone.now) {
      appState.lastChordEventTime = Tone.now();
    }

    // Check if any chords left active
    if (Object.keys(appState.activeVoicings).length === 0) {
      updateTint(null); // Fade out
      document.getElementById("current-chord").innerText = "—";
      document.getElementById("notes-display").innerHTML = "";
    }

    const keyEl = document.querySelector(`.key[data-note="${degreeIndex + 1}"]`);
    if (keyEl) keyEl.classList.remove("active");
    const npBtn = document.querySelector(`.np-btn[data-note="${degreeIndex + 1}"]`);
    if (npBtn) npBtn.classList.remove("active");
  }
}

function generateVoicingOptions(notes, octaves) {
  // Generate closed voicings for these notes in given octaves
  // notes: ["C", "E", "G"]

  let options = [];

  // For each inversion (0, 1, 2...)
  // Inversion 0: C E G
  // Inversion 1: E G C
  // Inversion 2: G C E

  const inversions = [];
  const len = notes.length;
  for (let i = 0; i < len; i++) {
    const inv = [];
    for (let j = 0; j < len; j++) {
      inv.push(notes[(i + j) % len]);
    }
    inversions.push(inv);
  }

  // For each octave, and each inversion, assign octaves to make it valid (ascending)
  // e.g. Inversion E G C. If base is E3, G3, C4.
  octaves.forEach(baseOctave => {
    inversions.forEach(invNotes => {
      // Build absolute notes
      let currentOctave = parseInt(baseOctave);
      let voicing = [];
      let lastChroma = -1;

      // We need a reference 'C' to know when we wrapped?
      // Tonal Strategy:
      // Just assign `currentOctave` to first note.
      // For subsequent notes, if chroma < prev chroma, increment octave.

      invNotes.forEach((n, idx) => {
        const nObj = note(n);
        if (idx > 0) {
          const prevNObj = note(invNotes[idx - 1]);
          if (nObj.chroma < prevNObj.chroma) {
            // Check strictly wrapping?
            // Yes, E(4) -> G(7) -> C(0). 0 < 7, so C must be next octave.
            currentOctave++;
          }
        }
        voicing.push(n + currentOctave);
      });
      options.push(voicing);
    });
  });

  return options;
}

function getBestVoicing(lastVoicing, options) {
  // Minimize total semi-tone distance
  // We assume same number of notes for now?
  // If number of notes differs (Triad vs 7th), we match as best we can.
  // Logic: Pad or truncate? Or just compare first N?
  // Let's compare all against all? No, voice-to-voice.
  // Sort voicings by pitch? They are already sorted pitch-wise.

  let best = options[0];
  let minDiff = Infinity;

  // Helper to get MIDI
  const getMidi = (n) => note(n).midi;

  const lastMidi = lastVoicing.map(getMidi);

  options.forEach(opt => {
    const currentMidi = opt.map(getMidi);

    // Calculate distance
    // If sizes differ:
    // Size 3 -> 4: (C E G) -> (C E G Bb). C->C, E->E, G->G, G->Bb?
    // Let's align by pitch/index.

    let diff = 0;
    const maxLen = Math.max(lastMidi.length, currentMidi.length);

    for (let i = 0; i < maxLen; i++) {
      const v1 = lastMidi[i % lastMidi.length];
      const v2 = currentMidi[i % currentMidi.length];
      diff += Math.abs(v2 - v1);
    }

    if (diff < minDiff) {
      minDiff = diff;
      best = opt;
    }
  });

  return best;
}

function updateDisplay(chord, voicing) {
  document.getElementById("current-chord").innerText = chord.displayName || chord.name || chord.notes[0];
  // Show played notes
  document.getElementById("notes-display").innerText = voicing.join(" - ");
}

// Update Active Chords (Hot-Swap / Transitions)
function updateActiveChords() {
  if (!appState.isAudioStarted) return;
  // Iterate over all active keys and refresh them
  Object.keys(appState.activeVoicings).forEach(key => {
    const degree = parseInt(key);
    startChord(degree); // startChord now handles note diffing internally
  });
}

function changeGlobalKey(direction) {
  const currentKey = appState.root;
  let index = KEY_ORDER.indexOf(currentKey);
  if (index === -1) index = 0; // Fallback

  let newIndex = (index + direction) % KEY_ORDER.length;
  if (newIndex < 0) newIndex = KEY_ORDER.length + newIndex;

  const newKey = KEY_ORDER[newIndex];
  appState.root = newKey;

  // Update UI
  updateKeyUI();

  // Update any active chords to new key
  updateActiveChords();
  updateScaleDegreeLabels();
  initThereminScale(); // Update Theremin grid on hotkey change
}

// Helper for UI updates
function updateModifierUI(modName, isActive) {
  const badgeEl = document.getElementById(`mod-${modName}`);
  if (badgeEl) isActive ? badgeEl.classList.add("active") : badgeEl.classList.remove("active");

  const npBtn = document.getElementById(`np-${modName}`);
  if (npBtn) isActive ? npBtn.classList.add("active") : npBtn.classList.remove("active");
}

// Set Modifier State (for Mouse/Keyboard)
function setModifier(modName, isActive) {
  const transModNames = ["rootShiftUp", "rootShiftDown"];
  const isTransMod = transModNames.includes(modName);

  if (isActive) {
    appState.modifiers[modName] = true;
    appState.physicalModifiers.add(modName);
    updateModifierUI(modName, true);

    // GROUP EXCLUSIVITY:
    Object.keys(appState.modifiers).forEach(m => {
      if (m === modName) return;

      const isM7Combo = (modName === "minor" && m === "dominant") || (modName === "dominant" && m === "minor");
      const isM6Combo = (modName === "minor" && m === "majorSixth") || (modName === "majorSixth" && m === "minor");
      const mIsTrans = transModNames.includes(m);

      if (isTransMod) {
        // If we pressed a Trans Mod, only clear other Trans Mods
        if (mIsTrans) {
          appState.modifiers[m] = false;
          updateModifierUI(m, false);
        }
      } else {
        // If we pressed a Quality Mod, clear other Quality Mods (except special combos)
        if (!mIsTrans && !isM7Combo && !isM6Combo) {
          appState.modifiers[m] = false;
          updateModifierUI(m, false);
        }
      }
    });

    if (appState.modReleaseTimeout) {
      clearTimeout(appState.modReleaseTimeout);
      appState.modReleaseTimeout = null;
    }
  } else {
    appState.physicalModifiers.delete(modName);

    if (appState.modReleaseTimeout) clearTimeout(appState.modReleaseTimeout);

    appState.modReleaseTimeout = setTimeout(() => {
      if (!appState.physicalModifiers.has(modName)) {
        appState.modifiers[modName] = false;
        updateModifierUI(modName, false);
      }

      if (appState.physicalModifiers.size === 0) {
        Object.keys(appState.modifiers).forEach(m => {
          appState.modifiers[m] = false;
          updateModifierUI(m, false);
        });
      }
      updateActiveChords();
      appState.modReleaseTimeout = null;
    }, 150);
  }

  updateActiveChords();
}

// Event Listeners
document.getElementById("start-audio").addEventListener("click", () => {
  initAudio();
});

// Help Modal Logic
const helpModal = document.getElementById("help-modal");
const helpBtn = document.getElementById("help-btn");
const closeModalBtn = document.getElementById("close-modal");

helpBtn.addEventListener("click", () => {
  if (settingsModal) settingsModal.style.display = "none";
  helpModal.style.display = "flex";
  helpBtn.blur();
});

closeModalBtn.addEventListener("click", () => {
  helpModal.style.display = "none";
});

// Close when clicking outside content
helpModal.addEventListener("click", (e) => {
  if (e.target === helpModal) {
    helpModal.style.display = "none";
  }
});

// Settings Modal Logic
const settingsModal = document.getElementById("settings-modal");
const settingsBtn = document.getElementById("settings-btn");
const closeSettingsModalBtn = document.getElementById("close-settings-modal");
const handednessToggleBtn = document.getElementById("handedness-toggle-btn");

function applyHandedness(isLeftHanded) {
  appState.leftHanded = isLeftHanded;
  document.body.classList.toggle("left-handed", isLeftHanded);
  if (handednessToggleBtn) {
    handednessToggleBtn.innerText = isLeftHanded ? "Right-Handed" : "Left-Handed";
    handednessToggleBtn.classList.toggle("active", isLeftHanded);
  }
  try {
    localStorage.setItem("therochord_left_handed", isLeftHanded ? "1" : "0");
  } catch {}
}

if (settingsBtn && settingsModal) {
  settingsBtn.addEventListener("click", () => {
    settingsModal.style.display = "flex";
    settingsBtn.blur();
  });
}

if (closeSettingsModalBtn && settingsModal) {
  closeSettingsModalBtn.addEventListener("click", () => {
    settingsModal.style.display = "none";
  });
}

if (settingsModal) {
  settingsModal.addEventListener("click", (e) => {
    if (e.target === settingsModal) {
      settingsModal.style.display = "none";
    }
  });
}

if (handednessToggleBtn) {
  handednessToggleBtn.addEventListener("click", (e) => {
    applyHandedness(!appState.leftHanded);
    e.target.blur();
  });
}

// Make each entire settings row clickable/tappable
document.querySelectorAll(".setting-row").forEach(row => {
  row.addEventListener("click", (e) => {
    if (e.target.closest("button")) return; // Avoid double-triggering
    const btn = row.querySelector("button");
    if (btn) btn.click();
  });
});


const ROMAN_NUMERALS = ["I", "II", "III", "IV", "V", "VI", "VII"];

function updateScaleDegreeLabels() {
  const chords = getScaleChords(appState.root, appState.scaleType);
  chords.forEach((chord, idx) => {
    const base = ROMAN_NUMERALS[idx] || String(idx + 1);
    let label = base;
    if (chord.thirdInt === "3m" && chord.fifthInt === "5P") {
      label = base.toLowerCase();
    } else if (chord.thirdInt === "3m" && chord.fifthInt === "5d") {
      label = `${base.toLowerCase()}°`;
    } else if (chord.thirdInt === "3M" && chord.fifthInt === "5A") {
      label = `${base}+`;
    }

    const qwertyLabel = document.querySelector(`.key[data-note="${idx + 1}"] .mod-name`);
    if (qwertyLabel) qwertyLabel.textContent = label;

    const npBtn = document.querySelector(`.np-btn[data-note="${idx + 1}"]`);
    if (npBtn) {
      const shortcut = npBtn.querySelector(".np-shortcut");
      npBtn.textContent = "";
      if (shortcut) npBtn.appendChild(shortcut);
      npBtn.appendChild(document.createTextNode(label));
    }
  });
}

const KEY_LABELS = {
  C: "C", Db: "D♭", D: "D", Eb: "E♭", E: "E", F: "F",
  Gb: "G♭", G: "G", Ab: "A♭", A: "A", Bb: "B♭", B: "B"
};

const SCALE_LABELS = {
  "major": "Major",
  "minor": "Minor",
  "harmonic minor": "Harmonic Minor",
  "melodic minor": "Melodic Minor",
  "ionian": "Ionian",
  "dorian": "Dorian",
  "phrygian": "Phrygian",
  "lydian": "Lydian",
  "mixolydian": "Mixolydian",
  "aeolian": "Aeolian",
  "locrian": "Locrian"
};

const keyBtn = document.getElementById("key-btn");
const keyValueEl = document.getElementById("key-value");
const keyModal = document.getElementById("key-modal");
const closeKeyModalBtn = document.getElementById("close-key-modal");
const keyOptionBtns = document.querySelectorAll(".key-option-btn");

const scaleBtn = document.getElementById("scale-btn");
const scaleValueEl = document.getElementById("scale-value");
const scaleModal = document.getElementById("scale-modal");
const closeScaleModalBtn = document.getElementById("close-scale-modal");
const scaleOptionBtns = document.querySelectorAll(".scale-option-btn");

function updateKeyUI() {
  if (keyValueEl) {
    keyValueEl.innerText = KEY_LABELS[appState.root] || appState.root;
  }
  keyOptionBtns.forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-key") === appState.root);
  });
}

function updateScaleUI() {
  if (scaleValueEl) {
    scaleValueEl.innerText = SCALE_LABELS[appState.scaleType] || appState.scaleType;
  }
  scaleOptionBtns.forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-scale") === appState.scaleType);
  });
}

if (keyBtn && keyModal) {
  keyBtn.addEventListener("click", () => {
    updateKeyUI();
    keyModal.style.display = "flex";
    keyBtn.blur();
  });
}

if (closeKeyModalBtn && keyModal) {
  closeKeyModalBtn.addEventListener("click", () => {
    keyModal.style.display = "none";
  });
}

if (keyModal) {
  keyModal.addEventListener("click", (e) => {
    if (e.target === keyModal) keyModal.style.display = "none";
  });
}

keyOptionBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    const newKey = btn.getAttribute("data-key");
    if (newKey) {
      appState.root = newKey;
      updateKeyUI();
      updateActiveChords();
      updateScaleDegreeLabels();
      initThereminScale();
    }
    if (keyModal) keyModal.style.display = "none";
    btn.blur();
  });
});

if (scaleBtn && scaleModal) {
  scaleBtn.addEventListener("click", () => {
    updateScaleUI();
    scaleModal.style.display = "flex";
    scaleBtn.blur();
  });
}

if (closeScaleModalBtn && scaleModal) {
  closeScaleModalBtn.addEventListener("click", () => {
    scaleModal.style.display = "none";
  });
}

if (scaleModal) {
  scaleModal.addEventListener("click", (e) => {
    if (e.target === scaleModal) scaleModal.style.display = "none";
  });
}

scaleOptionBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    const newScale = btn.getAttribute("data-scale");
    if (newScale) {
      appState.scaleType = newScale;
      updateScaleUI();
      updateActiveChords();
      updateScaleDegreeLabels();
      initThereminScale();
    }
    if (scaleModal) scaleModal.style.display = "none";
    btn.blur();
  });
});

updateKeyUI();
updateScaleUI();
updateScaleDegreeLabels();

document.getElementById("voice-leading-btn").addEventListener("click", (e) => {
  appState.voiceLeadingEnabled = !appState.voiceLeadingEnabled;
  const btn = e.currentTarget;
  btn.classList.toggle("active", appState.voiceLeadingEnabled);
  const valEl = document.getElementById("voice-leading-value");
  if (valEl) {
    valEl.innerText = appState.voiceLeadingEnabled ? "ON" : "OFF";
  }
  btn.blur();
});

function updateLayoutUI(isNumpad) {
  const defaultInterface = document.getElementById("default-interface");
  const numpadInterface = document.getElementById("numpad-interface");
  const toggleBtn = document.getElementById("layout-toggle-btn");

  if (isNumpad) {
    defaultInterface.style.display = "none";
    numpadInterface.style.display = "block";
    if (toggleBtn) {
      toggleBtn.innerText = "NUMPAD";
      toggleBtn.classList.add("active");
    }
  } else {
    defaultInterface.style.display = "block";
    numpadInterface.style.display = "none";
    if (toggleBtn) {
      toggleBtn.innerText = "QWERTY";
      toggleBtn.classList.remove("active");
    }
  }
}

const chordModeBtn = document.getElementById("chord-mode-btn");
const chordModeValueEl = document.getElementById("chord-mode-value");
const modeModal = document.getElementById("mode-modal");
const closeModeModalBtn = document.getElementById("close-mode-modal");
const modeDoneBtn = document.getElementById("mode-done-btn");
const modeOptionBtns = document.querySelectorAll(".mode-option-btn");
const modeBpmSection = document.getElementById("mode-bpm-section");
const bpmInput = document.getElementById("bpm-input");

const MODE_LABELS = {
  hold: "Hold",
  arpeggiate: "Arpeggio",
  strum: "Strum"
};

function updateModeUI() {
  if (chordModeValueEl) {
    chordModeValueEl.innerText = MODE_LABELS[appState.chordMode] || "Hold";
  }
  modeOptionBtns.forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-mode") === appState.chordMode);
  });
  const bpmDisabled = appState.chordMode === "hold";
  if (modeBpmSection) {
    modeBpmSection.classList.toggle("disabled", bpmDisabled);
  }
  if (bpmInput) {
    bpmInput.disabled = bpmDisabled;
  }
  document.querySelectorAll(".bpm-step-btn").forEach(btn => {
    btn.disabled = bpmDisabled;
  });
}

function setChordMode(newMode) {
  if (newMode === appState.chordMode) return;

  const heldDegrees = Object.keys(appState.activeVoicings).map(k => parseInt(k));
  // Cleanly stop any running patterns/sustained notes before switching modes
  heldDegrees.forEach(degree => stopChord(degree));

  appState.chordMode = newMode;
  updateModeUI();

  // Restart currently held chords in the new mode
  heldDegrees.forEach(degree => startChord(degree));
}

function setBpm(nextBpm, syncInput = true) {
  const clamped = Math.max(40, Math.min(240, Math.round(nextBpm)));
  appState.bpm = clamped;
  if (syncInput && bpmInput) bpmInput.value = clamped;
}

if (chordModeBtn && modeModal) {
  chordModeBtn.addEventListener("click", () => {
    if (bpmInput) bpmInput.value = appState.bpm;
    updateModeUI();
    modeModal.style.display = "flex";
    chordModeBtn.blur();
  });
}

const closeModeModal = () => {
  if (bpmInput) {
    const parsed = parseInt(bpmInput.value, 10);
    setBpm(isNaN(parsed) ? appState.bpm : parsed, true);
  }
  if (modeModal) modeModal.style.display = "none";
};

if (closeModeModalBtn) {
  closeModeModalBtn.addEventListener("click", closeModeModal);
}

if (modeDoneBtn) {
  modeDoneBtn.addEventListener("click", closeModeModal);
}

if (modeModal) {
  modeModal.addEventListener("click", (e) => {
    if (e.target === modeModal) closeModeModal();
  });
}

modeOptionBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    const mode = btn.getAttribute("data-mode");
    if (mode) setChordMode(mode);
    btn.blur();
  });
});

document.querySelectorAll(".bpm-step-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const delta = parseInt(btn.getAttribute("data-delta"), 10) || 0;
    setBpm(appState.bpm + delta, true);
    btn.blur();
  });
});

if (bpmInput) {
  bpmInput.addEventListener("input", () => {
    const parsed = parseInt(bpmInput.value, 10);
    if (!isNaN(parsed)) {
      setBpm(parsed, false);
    }
  });
  bpmInput.addEventListener("change", () => {
    const parsed = parseInt(bpmInput.value, 10);
    setBpm(isNaN(parsed) ? appState.bpm : parsed, true);
  });
  bpmInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === "Escape") {
      closeModeModal();
    }
  });
}

updateModeUI();

const voiceBtn = document.getElementById("voice-btn");
const voiceValueEl = document.getElementById("voice-value");
const voiceModal = document.getElementById("voice-modal");
const closeVoiceModalBtn = document.getElementById("close-voice-modal");
const voiceOptionBtns = document.querySelectorAll(".voice-option-btn");

function updateVoiceUI() {
  if (voiceValueEl) {
    voiceValueEl.innerText = VOICE_LABELS[appState.chordVoice] || "Triangle";
  }
  voiceOptionBtns.forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-voice") === appState.chordVoice);
  });
}

function setChordVoice(newVoice) {
  if (!VOICE_LABELS[newVoice] || newVoice === appState.chordVoice) return;

  const heldDegrees = Object.keys(appState.activeVoicings).map(k => parseInt(k));
  heldDegrees.forEach(degree => stopChord(degree));

  appState.chordVoice = newVoice;
  updateVoiceUI();

  if (appState.isAudioStarted && appState.reverb) {
    if (appState.synth) {
      try {
        appState.synth.releaseAll();
        appState.synth.dispose();
      } catch {}
    }
    appState.synth = createChordSynth(newVoice, appState.reverb);
    heldDegrees.forEach(degree => startChord(degree));
  }
}

if (voiceBtn && voiceModal) {
  voiceBtn.addEventListener("click", () => {
    updateVoiceUI();
    voiceModal.style.display = "flex";
    voiceBtn.blur();
  });
}

if (closeVoiceModalBtn && voiceModal) {
  closeVoiceModalBtn.addEventListener("click", () => {
    voiceModal.style.display = "none";
  });
}

if (voiceModal) {
  voiceModal.addEventListener("click", (e) => {
    if (e.target === voiceModal) voiceModal.style.display = "none";
  });
}

voiceOptionBtns.forEach(btn => {
  btn.addEventListener("click", () => {
    const voiceId = btn.getAttribute("data-voice");
    if (voiceId) setChordVoice(voiceId);
    if (voiceModal) voiceModal.style.display = "none";
    btn.blur();
  });
});

updateVoiceUI();

function updateInteractionState() {
  const isStarted = appState.isAudioStarted;
  const selectors = [
    ".key",
    ".mod-key",
    ".np-btn",
    "#mobile-theremin-btn",
    "#layout-toggle-btn",
    "#voice-leading-btn",
    "#key-btn",
    "#scale-btn",
    "#chord-mode-btn",
    "#voice-btn"
  ];

  selectors.forEach(selector => {
    document.querySelectorAll(selector).forEach(el => {
      if (isStarted) {
        el.classList.remove("disabled-interaction");
      } else {
        el.classList.add("disabled-interaction");
      }
    });
  });
}

document.getElementById("layout-toggle-btn").addEventListener("click", (e) => {
  const numpadInterface = document.getElementById("numpad-interface");
  const isCurrentlyNumpad = numpadInterface.style.display === "block";
  updateLayoutUI(!isCurrentlyNumpad);
  e.target.blur();
});



// Keyboard Input
window.addEventListener("keydown", (e) => {
  if (e.target === bpmInput) return; // Don't trigger chords while typing BPM
  if (e.repeat) return; // Prevent auto-repeat re-triggering globally

  // Check if key is one of ours
  const isModifier = dominantModifiers.includes(e.key) ||
    minorModifiers.includes(e.key) ||
    diminishedModifiers.includes(e.key) ||
    majorSixthModifiers.includes(e.key) ||
    augmentedModifiers.includes(e.key) ||
    rootShiftDownModifiers.includes(e.key) ||
    rootShiftUpModifiers.includes(e.key) ||
    majorSeventhModifiers.includes(e.key) ||
    halfDiminishedModifiers.includes(e.key) ||
    minorSeventhModifiers.includes(e.key) ||
    minorSixModifiers.includes(e.key) ||
    majorModifiers.includes(e.key);

  const num = parseInt(e.key);
  const isNoteKey = !isNaN(num) && num >= 1 && num <= 7;

  // Enter to start Audio
  if (e.key === "Enter") {
    // If modal is open, close it? Or just ignore Enter?
    if (helpModal.style.display === "flex") {
      e.preventDefault();
      helpModal.style.display = "none";
      return;
    }

    if (!appState.isAudioStarted) {
      e.preventDefault();
      initAudio();
      return;
    }
  }

  // Escape to close modals
  if (e.key === "Escape") {
    if (voiceModal && voiceModal.style.display === "flex") {
      voiceModal.style.display = "none";
      return;
    }
    if (keyModal && keyModal.style.display === "flex") {
      keyModal.style.display = "none";
      return;
    }
    if (scaleModal && scaleModal.style.display === "flex") {
      scaleModal.style.display = "none";
      return;
    }
    if (modeModal && modeModal.style.display === "flex") {
      closeModeModal();
      return;
    }
    if (settingsModal && settingsModal.style.display === "flex") {
      settingsModal.style.display = "none";
      return;
    }
    if (helpModal.style.display === "flex") {
      helpModal.style.display = "none";
      return;
    }
  }

  if (isModifier || isNoteKey) {
    e.preventDefault(); // Stop browser scrolling/selecting/focus moving
  }

  let modChanged = false;

  // HIDDEN HOTKEY: Global Key Shift (Enter + +/-)
  if (appState.modifiers.major) {
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      changeGlobalKey(1);
      return;
    }
    if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      changeGlobalKey(-1);
      return;
    }
  }

  // Modifiers tracking
  if (dominantModifiers.includes(e.key)) { setModifier("dominant", true); modChanged = true; }
  if (minorModifiers.includes(e.key)) { setModifier("minor", true); modChanged = true; }
  if (diminishedModifiers.includes(e.key)) { setModifier("diminished", true); modChanged = true; }
  if (majorSixthModifiers.includes(e.key)) { setModifier("majorSixth", true); modChanged = true; }
  if (augmentedModifiers.includes(e.key)) { setModifier("augmented", true); modChanged = true; }
  if (rootShiftDownModifiers.includes(e.key)) { setModifier("rootShiftDown", true); modChanged = true; }
  if (rootShiftUpModifiers.includes(e.key)) { setModifier("rootShiftUp", true); modChanged = true; }
  if (majorSeventhModifiers.includes(e.key)) { setModifier("majorSeventh", true); modChanged = true; }
  if (halfDiminishedModifiers.includes(e.key)) { setModifier("halfDiminished", true); modChanged = true; }
  if (minorSeventhModifiers.includes(e.key)) { setModifier("minorSeventh", true); modChanged = true; }
  if (minorSixModifiers.includes(e.key)) { setModifier("minorSix", true); modChanged = true; }
  if (majorModifiers.includes(e.key)) { setModifier("major", true); modChanged = true; }



  if (!isNaN(num) && num >= 1 && num <= 7) {
    promptForAudioEngine(() => {
      // Debounce/Latency for Modifier Sync (20ms)
      // If user presses Key then Modifier within 20ms, we want the modified chord.
      appState.pendingChordStarts[num] = setTimeout(() => {
        startChord(num - 1);
        delete appState.pendingChordStarts[num];
      }, 25);
    });
  }
});

window.addEventListener("keyup", (e) => {
  if (e.target === bpmInput) return; // Don't interfere while typing BPM
  let modChanged = false;
  // Modifiers tracking
  if (dominantModifiers.includes(e.key)) { setModifier("dominant", false); }
  if (minorModifiers.includes(e.key)) { setModifier("minor", false); }
  if (diminishedModifiers.includes(e.key)) { setModifier("diminished", false); }
  if (majorSixthModifiers.includes(e.key)) { setModifier("majorSixth", false); }
  if (augmentedModifiers.includes(e.key)) { setModifier("augmented", false); }
  if (rootShiftDownModifiers.includes(e.key)) { setModifier("rootShiftDown", false); }
  if (rootShiftUpModifiers.includes(e.key)) { setModifier("rootShiftUp", false); }
  if (majorSeventhModifiers.includes(e.key)) { setModifier("majorSeventh", false); }
  if (halfDiminishedModifiers.includes(e.key)) { setModifier("halfDiminished", false); }
  if (minorSeventhModifiers.includes(e.key)) { setModifier("minorSeventh", false); }
  if (minorSixModifiers.includes(e.key)) { setModifier("minorSix", false); }
  if (majorModifiers.includes(e.key)) { setModifier("major", false); }

  const num = parseInt(e.key);
  if (!isNaN(num) && num >= 1 && num <= 7) {
    // Cancel pending start if key is released quickly (tap < 20ms)
    if (appState.pendingChordStarts[num]) {
      clearTimeout(appState.pendingChordStarts[num]);
      delete appState.pendingChordStarts[num];
    }
    stopChord(num - 1);
  }
});

function promptForAudioEngine(onInitiated) {
  if (!appState.isAudioStarted) {
    if (!isNativePlatform) {
      alert("Click OK to confirm 'Start audio engine'");
    }
    initAudio();
    if (!isNativePlatform) return;
  }
  if (Tone.context && Tone.context.state !== "running") {
    Tone.start().catch(() => {});
  }
  if (onInitiated) {
    onInitiated();
  }
}


// Click/Touch Input for QWERTY Chord Keys
document.querySelectorAll(".key").forEach(keyEl => {
  const num = parseInt(keyEl.getAttribute("data-note"));

  const start = (e) => {
    e.preventDefault();
    promptForAudioEngine(() => {
      startChord(num - 1);
    });
  };
  const stop = (e) => {
    e.preventDefault();
    stopChord(num - 1);
  };

  keyEl.addEventListener("mousedown", start);
  keyEl.addEventListener("mouseup", stop);
  keyEl.addEventListener("mouseleave", stop);
  keyEl.addEventListener("touchstart", start);
  keyEl.addEventListener("touchend", stop);
  keyEl.addEventListener("touchcancel", stop);
});

// Click/Touch Input for QWERTY Modifier Keys
document.querySelectorAll(".mod-key").forEach(modEl => {
  const modName = modEl.id.replace("mod-", "");

  const activate = (e) => {
    e.preventDefault();
    setModifier(modName, true);
  };
  const deactivate = (e) => {
    e.preventDefault();
    setModifier(modName, false);
  };

  modEl.addEventListener("mousedown", activate);
  modEl.addEventListener("mouseup", deactivate);
  modEl.addEventListener("mouseleave", deactivate);
  modEl.addEventListener("touchstart", activate);
  modEl.addEventListener("touchend", deactivate);
  modEl.addEventListener("touchcancel", deactivate);
});

// Numpad Interactions
document.querySelectorAll(".np-btn").forEach(btn => {
  // If it's a note key
  if (btn.hasAttribute("data-note")) {
    const num = parseInt(btn.getAttribute("data-note"));

    // Touch/Mouse support
    const start = (e) => {
      e.preventDefault(); // Prevent double firing if hybrid
      promptForAudioEngine(() => {
        startChord(num - 1);
      });
    };
    const stop = (e) => {
      e.preventDefault();
      stopChord(num - 1);
    };

    btn.addEventListener("mousedown", start);
    btn.addEventListener("mouseup", stop);
    btn.addEventListener("mouseleave", stop);

    btn.addEventListener("touchstart", start);
    btn.addEventListener("touchend", stop);
    btn.addEventListener("touchcancel", stop);

  } else {
    // It's a modifier key
    const id = btn.id; // e.g., "np-dominant"
    if (!id) return;

    const modName = id.replace("np-", "");

    const activate = (e) => {
      e.preventDefault();
      setModifier(modName, true);
    };
    const deactivate = (e) => {
      e.preventDefault();
      setModifier(modName, false);
    };

    btn.addEventListener("mousedown", activate);
    btn.addEventListener("mouseup", deactivate);
    btn.addEventListener("mouseleave", deactivate);

    btn.addEventListener("touchstart", activate);
    btn.addEventListener("touchend", deactivate);
    btn.addEventListener("touchcancel", deactivate);
  }
});
// -------------------------------------------------------------------
// Theremin Logic
// -------------------------------------------------------------------
const thereminContainer = document.getElementById("theremin-container");
const thereminBar = document.getElementById("theremin-bar"); // Need this for ticks
const pitchIndicator = document.getElementById("pitch-indicator");
const mobileThereminBtn = document.getElementById("mobile-theremin-btn");

let isThereminActive = false;

// Generate Scale Grid
function initThereminScale() {
  if (!thereminBar) return;

  // Clear existing ticks (preserve pitch-indicator)
  const existingTicks = thereminBar.querySelectorAll(".theremin-tick");
  existingTicks.forEach(tick => tick.remove());

  const scaleName = `${appState.root} ${appState.scaleType}`;
  const scale = Scale.get(scaleName);

  // Tonal.js might return notes like "C#", "Db". Map to Chroma index (0-11) for comparison.
  // Note.chroma("C") -> 0, Note.chroma("C#") -> 1, etc.
  const scaleChromas = scale.notes.map(n => Note.chroma(n));
  const rootChroma = Note.chroma(appState.root);

  // We want to generate ticks for 36 semitones (C3 to C6)
  // C3 is index 0. C6 is index 36.
  for (let i = 0; i <= THEREMIN_SEMITONES; i++) {
    const tick = document.createElement("div");
    tick.classList.add("theremin-tick");

    // Calculate position percentage from bottom (0% pitch to 100% pitch)
    // i=0 -> 0% (bottom), i=36 -> 100% (top)
    const percent = (i / THEREMIN_SEMITONES) * 100;
    tick.style.bottom = `${percent}%`; // Use bottom positioning
    tick.style.top = 'auto'; // Override default absolute top if any
    tick.style.transform = 'translateY(50%)'; // Center on line

    // Note Type Logic
    // C3 corresponds to chroma 0 (C).
    // i=0 is C3 (Chroma 0).
    const currentChroma = i % 12;

    if (currentChroma === rootChroma) {
      tick.classList.add("root");
    } else if (scaleChromas.includes(currentChroma)) {
      tick.classList.add("natural");
    } else {
      tick.classList.add("accidental");
    }

    thereminBar.appendChild(tick);
  }
}

// Call on load
initThereminScale();

function getPitchFromY(y) {
  // Use the visual bar as the reference for range
  if (!thereminBar) return THEREMIN_MIN_FREQ;

  const rect = thereminBar.getBoundingClientRect();

  // Clamp Y to the bar area (so going outside maintains min/max)
  const clampedY = Math.max(rect.top, Math.min(y, rect.bottom));

  // Map Top (rect.top) -> High Pitch (1.0), Bottom (rect.bottom) -> Low Pitch (0.0)
  const normalized = 1 - ((clampedY - rect.top) / rect.height);

  // Using Logarithmic scale for pitch perception
  // f = f_min * (f_max / f_min)^normalized
  const freq = THEREMIN_MIN_FREQ * Math.pow(THEREMIN_MAX_FREQ / THEREMIN_MIN_FREQ, normalized);
  return freq;
}

window.addEventListener("mousedown", (e) => {
  // Disable click-anywhere mouse theremin in native mobile app (uses antenna button + tilt)
  if (isNativePlatform) return;

  // Left Click only
  if (e.button !== 0) return;

  // Only if audio is started
  if (!appState.isAudioStarted) return;

  // Ignore clicks on buttons, inputs, headers, controls, and modals
  if (
    e.target.closest('button, select, input, label, header, .controls, .modal-overlay, .key, .np-btn, .mod-key, #settings-btn, #chord-info-container')
  ) {
    return;
  }

  isThereminActive = true;
  const freq = getPitchFromY(e.clientY);

  if (appState.thereminSynth) {
    appState.thereminSynth.triggerAttack(freq);
  }

  // Update Visuals
  pitchIndicator.classList.add("active");
  if (thereminContainer) thereminContainer.classList.add("active");
  toggleBgEffect(true); // Show BG + Flip
  updateThereminVisuals(e.clientY);
});

window.addEventListener("mousemove", (e) => {
  if (isThereminActive && appState.thereminSynth) {
    const freq = getPitchFromY(e.clientY);
    appState.thereminSynth.setNote(freq); // MonoSynth uses setNote for glide
    updateThereminVisuals(e.clientY);
  } else {
    // Just update visuals passively if we want? Or hidden?
    // User said "Show a vertical bar... indicating what pitch we're on"
    // Let's update it passively too so they know where they will start.
    updateThereminVisuals(e.clientY);
  }
});

window.addEventListener("mouseup", () => {
  if (isThereminActive) {
    isThereminActive = false;
    if (appState.thereminSynth) {
      appState.thereminSynth.triggerRelease();
    }
    pitchIndicator.classList.remove("active");
    if (thereminContainer) thereminContainer.classList.remove("active");
    toggleBgEffect(false); // Hide BG
  }
});

function updateThereminVisuals(y) {
  // Clamp Y to window
  const clampedY = Math.max(0, Math.min(y, window.innerHeight));
  pitchIndicator.style.top = `${clampedY}px`;
  // We used bottom: 50% / top... actually in CSS we put absolute positioning.
  // Let's just set top directly.
  // CSS was: #pitch-indicator { position: absolute; ... }
  // But #theremin-bar is the container. #theremin-container is fixed.
  // #theremin-bar depends on height.

  // Wait, the pitch indicator is inside the bar.
  // Ideally we track GLOBAL Y, but the indicator is inside a container.
  // Since container is centered 80vh, we need relative Y.

  // Easier approach: Move the indicator in the Fixed container?
  // Actually, simply setting `top` on floating fixed element is tricky if nested.

  // Let's simplify: Set the indicator's position relative to the viewport using fixed?
  // No, it's inside #theremin-bar (relative).

  // Let's map global Y to percentage of the bar.
  const containerRect = document.getElementById("theremin-bar").getBoundingClientRect();
  const relativeY = y - containerRect.top;
  const percent = Math.max(0, Math.min(100, (relativeY / containerRect.height) * 100));

  pitchIndicator.style.top = `${percent}%`;
  pitchIndicator.style.bottom = 'auto';
  pitchIndicator.style.transform = 'translate(-50%, -50%)'; // Center on cursor vertically
}

// -------------------------------------------------------------------
// Mobile Theremin / Accelerometer Logic
// -------------------------------------------------------------------

if (mobileThereminBtn) {
  let usingNativeTilt = false;

  const activateMobileTheremin = async (e) => {
    e.preventDefault();
    if (!appState.isAudioStarted) {
      if (isNativePlatform) {
        initAudio();
      } else {
        alert("Please press 'Start audio engine' (Enter) before using the Theremin lead.");
        return;
      }
    }

    if (Tone.context && Tone.context.state !== "running") {
      Tone.start().catch(() => {});
    }

    if (appState.mobileThereminEnabled) return;

    appState.mobileThereminEnabled = true;
    mobileThereminBtn.classList.add("active");

    // Start the theremin sound
    isThereminActive = true;
    if (appState.thereminSynth) {
      appState.thereminSynth.triggerAttack(THEREMIN_MIN_FREQ);
    }
    pitchIndicator.classList.add("active");
    if (thereminContainer) thereminContainer.classList.add("active");
    toggleBgEffect(true);

    if (isNativePlatform) {
      usingNativeTilt = await startNativeTilt(handleOrientation);
      if (!usingNativeTilt) {
        window.addEventListener("deviceorientation", handleOrientation);
      }
    } else {
      window.addEventListener("deviceorientation", handleOrientation);
    }
  };

  const deactivateMobileTheremin = (e) => {
    e.preventDefault();
    if (!appState.mobileThereminEnabled) return;

    appState.mobileThereminEnabled = false;
    mobileThereminBtn.classList.remove("active");

    // Stop the theremin sound
    isThereminActive = false;
    if (appState.thereminSynth) {
      appState.thereminSynth.triggerRelease();
    }
    pitchIndicator.classList.remove("active");
    if (thereminContainer) thereminContainer.classList.remove("active");
    toggleBgEffect(false);

    if (usingNativeTilt) {
      usingNativeTilt = false;
      stopNativeTilt();
    } else {
      window.removeEventListener("deviceorientation", handleOrientation);
    }
  };

  mobileThereminBtn.addEventListener("mousedown", activateMobileTheremin);
  mobileThereminBtn.addEventListener("touchstart", activateMobileTheremin);

  mobileThereminBtn.addEventListener("mouseup", deactivateMobileTheremin);
  mobileThereminBtn.addEventListener("touchend", deactivateMobileTheremin);
  mobileThereminBtn.addEventListener("touchcancel", deactivateMobileTheremin);
  mobileThereminBtn.addEventListener("mouseleave", deactivateMobileTheremin);
}

function handleOrientation(event) {
  if (!appState.mobileThereminEnabled || !appState.thereminSynth) return;

  // 'beta' is the front-to-back tilt in degrees [-180, 180]
  // We'll map a comfortable range (e.g., 30 to 90 degrees) to the pitch.
  let tilt = event.beta;

  // Clamp tilt
  const minTilt = 30;
  const maxTilt = 80;
  const clampedTilt = Math.max(minTilt, Math.min(tilt, maxTilt));

  // Normalize (0 to 1)
  const normalized = (clampedTilt - minTilt) / (maxTilt - minTilt);

  // Invert if needed: 0 is bottom (min freq), 1 is top (max freq)
  // Higher tilt (closer to 90) = Higher pitch

  const freq = THEREMIN_MIN_FREQ * Math.pow(THEREMIN_MAX_FREQ / THEREMIN_MIN_FREQ, normalized);
  appState.thereminSynth.setNote(freq);

  // Update visuals using normalized value for the bar percentage
  // 1 - normalized because the bar is top-down (0 is top?)
  // Wait, getPitchFromY maps 1.0 to top, 0.0 to bottom.
  // Our normalized 1.0 is max freq (top).
  updateThereminVisualsFromNormalized(normalized);
}

function updateThereminVisualsFromNormalized(normalized) {
  // percentage from top (0% is top, 100% is bottom)
  const percent = (1 - normalized) * 100;
  pitchIndicator.style.top = `${percent}%`;
  pitchIndicator.style.bottom = 'auto';
  pitchIndicator.style.transform = 'translate(-50%, -50%)';
}

// -------------------------------------------------------------------
// Web MIDI Input Logic
// -------------------------------------------------------------------

function initMIDI() {
  if (navigator.requestMIDIAccess) {
    navigator.requestMIDIAccess()
      .then(onMIDISuccess, onMIDIFailure);
  } else {
    console.warn("Web MIDI API not supported in this browser.");
  }
}

function onMIDISuccess(midiAccess) {
  appState.midiEnabled = true;
  console.log("MIDI Access Granted");

  for (let input of midiAccess.inputs.values()) {
    input.onmidimessage = handleMIDIMessage;
    console.log(`Listening to MIDI input: ${input.name}`);
  }

  midiAccess.onstatechange = (e) => {
    if (e.port.type === 'input' && e.port.state === 'connected') {
      e.port.onmidimessage = handleMIDIMessage;
      console.log(`MIDI input connected: ${e.port.name}`);
    }
  };
}

function onMIDIFailure() {
  console.warn("Could not access MIDI devices.");
}

function handleMIDIMessage(message) {
  const [status, data1, data2] = message.data;
  // CC message: 176 + channel (0-15). 176 is channel 1.
  const isCC = (status & 0xf0) === 0xb0;

  if (isCC) {
    const cc = data1;
    const value = data2;

    if (cc === 1) {
      // CC #1: Fader (0-127) -> Pitch
      const normalized = value / 127;
      // Map to frequency (logarithmic)
      const freq = THEREMIN_MIN_FREQ * Math.pow(THEREMIN_MAX_FREQ / THEREMIN_MIN_FREQ, normalized);

      if (appState.thereminSynth) {
        appState.thereminSynth.setNote(freq);
      }

      // Update visuals
      updateThereminVisualsFromNormalized(normalized);
    }
    else if (cc === 2) {
      // CC #2: FSR Pressure (0-127) -> Volume/Trigger
      const normalized = value / 127;

      if (value > 5) {
        // Map pressure to volume: -40dB (very quiet) to +5dB (full)
        const volume = (normalized * 45) - 40;

        if (appState.thereminSynth) {
          appState.thereminSynth.volume.value = volume;

          if (!isThereminActive) {
            isThereminActive = true;
            appState.thereminSynth.triggerAttack(appState.thereminSynth.frequency.value);
            pitchIndicator.classList.add("active");
            toggleBgEffect(true);
          }
        }
      } else {
        if (isThereminActive && appState.thereminSynth) {
          isThereminActive = false;
          appState.thereminSynth.triggerRelease();
          pitchIndicator.classList.remove("active");
          toggleBgEffect(false);
        }
      }
    }
  }
}

// Initialize Layout Default
window.addEventListener("load", () => {
  // Detect motion sensor / touch support for Theremin button
  const hasMotion = typeof DeviceOrientationEvent !== 'undefined' || typeof DeviceMotionEvent !== 'undefined';
  const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

  if (isNativePlatform || (hasMotion && hasTouch)) {
    document.body.classList.add("has-accel");
  }

  if (window.innerWidth < 600) {
    updateLayoutUI(true);
    const subtext = document.getElementById("start-audio-subtext");
    if (subtext && !isNativePlatform) {
      subtext.innerText = "(please turn off silent mode on your phone)";
    }
  }

  // Restore saved handedness preference
  try {
    const savedLeftHanded = localStorage.getItem("therochord_left_handed") === "1";
    applyHandedness(savedLeftHanded);
  } catch {}

  if (isNativePlatform) {
    // Auto-start audio immediately with no button prompt on native iOS/Android
    initAudio();

    // Silent safety net in case WKWebView suspends Web Audio until first touch
    const ensureAudioRunning = () => {
      if (Tone.context && Tone.context.state !== "running") {
        Tone.start().catch(() => {});
      }
    };
    window.addEventListener("pointerdown", ensureAudioRunning, { passive: true });
    window.addEventListener("touchstart", ensureAudioRunning, { passive: true });

    // Resume AudioContext after returning from background / phone calls
    onAppResume(() => {
      ensureAudioRunning();
    });
  }

  updateInteractionState(); // Initialize interaction state

  // Register PWA service worker on web only (not inside Capacitor native shell)
  if (!isNativePlatform && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch((err) => {
      console.warn("Service worker registration failed:", err);
    });
  }
});
