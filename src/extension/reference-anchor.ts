import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { BeforeAgentStartEvent, ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";

type Message = ContextWithSystemEvent["messages"][number];

/** A single placement hint, never a cache of facts. Only an unchanged, freshly
 * prepared reference can stay at the prior user boundary. The current trigger must
 * still be present; a filtered or shifted anchor falls back to that trigger. */
export class ReferencePrefix {
	private prior?: { index: number; timestamp: number; digest: string; userDigest: string; current: () => boolean };

	clear(): void { delete this.prior; }

	position(messages: readonly Message[], trigger: number, text: string, current: () => boolean): number {
		const previous = this.prior;
		this.clear();
		const message = messages[trigger];
		if (!text || message?.role !== "user") return trigger;
		const digest = createHash("sha256").update(text, "utf16le").digest("hex");
		const candidate = previous && messages[previous.index];
		// Avoid hashing or retaining image payloads. A missing digest simply
		// disables cross-turn reuse, never the current reference.
		if (previous && previous.index < trigger && previous.digest === digest
			&& candidate?.role === "user" && candidate.timestamp === previous.timestamp
			&& userDigest(candidate) === previous.userDigest && previous.current()) {
			this.prior = previous;
			return previous.index;
		}
		const key = userDigest(message);
		if (key) this.prior = { index: trigger, timestamp: message.timestamp, digest, userDigest: key, current };
		return trigger;
	}
}

function userDigest(message: Extract<Message, { role: "user" }>): string | undefined {
	const content = message.content;
	if (typeof content !== "string" && content.some(part => part.type !== "text")) return undefined;
	return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

/** Pi emits the starting trigger before queued nextTurn messages. Its context hook receives clones. */
export class ReferenceAnchor {
	private readonly role: "user" | "custom";
	private readonly custom: Extract<Message, { role: "custom" }> | undefined;
	private timestamp: number | undefined;
	private occurrences = 0;
	private compacted = false;

	constructor(trigger: BeforeAgentStartEvent) {
		this.role = trigger.messageType;
		this.custom = trigger.messageType === "custom" ? trigger.message : undefined;
	}

	observe(message: Message): void {
		if (this.compacted || message.role !== this.role) return;
		if (message.role === "user") this.timestamp ??= message.timestamp;
		if (this.matches(message)) this.occurrences++;
	}

	afterCompaction(): void { this.compacted = true; }

	position(messages: readonly Message[]): number {
		if (this.compacted) return messages.findIndex((message) => message.role === "compactionSummary");
		// Count collisions from this run (including identical queued customs) from the tail. An
		// identical prior submission cannot select older history. Recompute the position because
		// earlier context handlers may remove messages and shift a different match into the old slot.
		let remaining = this.occurrences;
		for (let i = messages.length - 1; remaining > 0 && i >= 0; i--) {
			if (this.matches(messages[i]) && --remaining === 0) return i;
		}
		return -1;
	}

	private matches(message: Message | undefined): boolean {
		if (message?.role !== this.role) return false;
		if (message.role === "user") return message.timestamp === this.timestamp;
		// Pi stamps custom messages again when persisting. Match type and content so filtering a
		// different annotation of the same type does not change the trigger's occurrence count.
		return this.custom !== undefined && message.customType === this.custom.customType
			&& isDeepStrictEqual(message.content, this.custom.content);
	}
}
