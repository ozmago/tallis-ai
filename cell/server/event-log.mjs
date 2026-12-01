import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";

const defaultFileOps = { closeSync, fstatSync, fsyncSync, ftruncateSync, openSync, readFileSync, writeSync };

function readEvents(path, fileOps) {
  if (!existsSync(path)) return [];
  let buffer = fileOps.readFileSync(path);
  if (buffer.length > 0 && buffer.at(-1) !== 0x0a) {
    const completeLength = buffer.lastIndexOf(0x0a) + 1;
    const descriptor = fileOps.openSync(path, "r+");
    try {
      fileOps.ftruncateSync(descriptor, completeLength);
      fileOps.fsyncSync(descriptor);
    } finally {
      fileOps.closeSync(descriptor);
    }
    buffer = buffer.subarray(0, completeLength);
  }
  return buffer.toString("utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line));
}

export class ChatEventLog {
  constructor({ path, now = () => Date.now(), fileOps = {} }) {
    this.path = path;
    this.now = now;
    this.fileOps = { ...defaultFileOps, ...fileOps };
    this.events = readEvents(path, this.fileOps);
    this.listeners = new Set();
    // Events heard in order (QW4): one a listener appends while it hears another waits until every listener heard that one.
    this.unheard = [];
    this.telling = false;
    for (let index = 0; index < this.events.length; index += 1) {
      if (this.events[index].seq !== index + 1) {
        throw new Error(`chat event sequence is not contiguous at ${index + 1}`);
      }
    }
  }

  append(event) {
    const stored = {
      seq: this.events.length + 1,
      at: new Date(this.now()).toISOString(),
      ...event,
    };
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const descriptor = this.fileOps.openSync(this.path, "a", 0o600);
    const previousLength = this.fileOps.fstatSync(descriptor).size;
    try {
      const buffer = Buffer.from(`${JSON.stringify(stored)}\n`);
      let offset = 0;
      while (offset < buffer.length) {
        const written = this.fileOps.writeSync(descriptor, buffer, offset, buffer.length - offset);
        if (written <= 0) throw new Error("chat event log write made no progress");
        offset += written;
      }
      this.fileOps.fsyncSync(descriptor);
    } catch (error) {
      this.fileOps.ftruncateSync(descriptor, previousLength);
      this.fileOps.fsyncSync(descriptor);
      throw error;
    } finally {
      this.fileOps.closeSync(descriptor);
    }
    this.events.push(stored);
    this.unheard.push(stored);
    if (!this.telling) {
      this.telling = true;
      // A listener that throws stops that event's later listeners, as before; the events behind it are still told (Codex
      // review), and the first error is thrown after.
      let failed = null;
      try {
        while (this.unheard.length) {
          const next = this.unheard.shift();
          try { for (const listener of this.listeners) listener(next); } catch (error) { failed ??= { error }; }
        }
      } finally {
        this.telling = false;
      }
      if (failed) throw failed.error;
    }
    return stored;
  }

  after(seq = 0) {
    return this.events.filter((event) => event.seq > seq);
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
