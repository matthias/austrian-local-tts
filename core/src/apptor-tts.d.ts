// Types for apptor's front end and synthesis, vendor/apptor/apptor-tts.js (apptor-tiny-tts-at v0.2, Apache-2.0,
// fetched by core/fetch.sh): only the parts this repository uses. apptor.ts loads the file at run time by URL.
import type * as OrtModule from "onnxruntime-web";

export type Ort = typeof OrtModule;
export type Session = OrtModule.InferenceSession;

/** One phone and its stress: 0 none, 1 main, 2 secondary. */
export type Unit = [phone: string, stress: number];
/** {word: "phones"}: phones separated by spaces, ˈ / ˌ after the vowel with the main / secondary stress. */
export type Lexicon = Record<string, string>;

export interface G2PMeta { chars: string[]; units: string[]; max_len: number }

/** Letters to phones: the lists first, then apptor's letters-to-phonemes model. austrian: accent 0.5 or more. */
export class G2P {
  constructor(ort: Ort, session: Session, meta: G2PMeta, exceptions?: Lexicon, austrian?: Lexicon);
  exceptions: Lexicon;
  austrian: Lexicon;
  cache: Map<string, Unit[]>;
  /** One word with apptor's rules (Kaffee, Prim-, Austrian -ig and s). */
  word(w: string, austrian?: boolean): Promise<Unit[]>;
  /** One word from the lists or the model, without those rules. */
  word1(w: string, austrian?: boolean): Promise<Unit[]>;
  /** The words of a piece, each as its units. */
  words(piece: string, austrian?: boolean): Promise<Unit[][]>;
}

/** The model input for one piece of a sentence. */
export interface Piece { symbols: string[]; ids: number[]; stress: number[] }
export type Phonemize = (text: string, options?: {austrian?: boolean}) => Promise<Piece>;
/** frontend-de.json: symbols, number words and the other tables of apptor's front end. */
export type FrontEndTables = Record<string, unknown>;
export function makeFrontEnd(F: FrontEndTables, g2p: G2P): Phonemize;

/** apptor-tiny-tts-at.json */
export interface VoiceMeta { sample_rate: number; max_tokens: number; inputs: string[]; voices: string[] }
export interface VocosKernels { a_real: OrtModule.Tensor; a_imag: OrtModule.Tensor; synth: OrtModule.Tensor }

export class Voice {
  constructor(ort: Ort, tts: Session, meta: VoiceMeta, phonemize: Phonemize, vocos?: Session | null);
  tts: Session;
  vocos: Session | null;
  kernels: VocosKernels | null;
  meta: VoiceMeta;
  setVocos(vocos: Session): void;
  /** Sentences, then clauses, so no piece is longer than the model takes. quickStart: a long first sentence is also
   *  cut at its commas. */
  parts(text: string, austrian?: boolean, quickStart?: boolean): Promise<Piece[]>;
}

/** Cuts the breathy noise after the last sound and fades out. */
export function trimTail(audio: Float32Array, sr: number, floorDb?: number, fadeMs?: number): Float32Array;
export function cardinal(value: number): string;
export function ordinal(value: number): string;
