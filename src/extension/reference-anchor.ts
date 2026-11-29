import type { BeforeAgentStartEvent, ContextWithSystemEvent } from "@earendil-works/pi-coding-agent";

type Message = ContextWithSystemEvent["messages"][number];

/** Pi emits the starting trigger before queued nextTurn messages. Its context hook receives clones. */
export class ReferenceAnchor {
	private readonly role: "user" | "custom";
	private readonly customType: string | undefined;
	private timestamp: number | undefined;
	private occurrences = 0;
	private index = -1;
	private compacted = false;

	constructor(trigger: BeforeAgentStartEvent) {
		this.role = trigger.messageType;
		this.customType = trigger.messageType === "custom" ? trigger.message.customType : undefined;
	}

	observe(message: Message): void {
		if (this.compacted || message.role !== this.role || (message.role === "custom" && message.customType !== this.customType)) return;
		if (message.role === "user") {
			this.timestamp ??= message.timestamp;
			if (message.timestamp !== this.timestamp) return;
		}
		this.occurrences++;
	}

	afterCompaction(): void { this.compacted = true; }

	position(messages: readonly Message[]): number {
		if (this.compacted) return messages.findIndex((message) => message.role === "compactionSummary");
		// Pi stamps custom messages again when persisting them. Their run-local ordinal and
		// custom type survive projection; user messages also retain the original timestamp.
		const matches = (message: Message | undefined) => message?.role === this.role
			&& (message.role === "custom" ? message.customType === this.customType : message.timestamp === this.timestamp);
		if (matches(messages[this.index])) return this.index;
		// Count collisions from this run (including identical queued customs) from the tail. An
		// identical prior submission, even in the same millisecond, cannot select older history.
		let remaining = this.occurrences;
		for (let i = messages.length - 1; remaining > 0 && i >= 0; i--) {
			if (matches(messages[i]) && --remaining === 0) {
				this.index = i;
				return i;
			}
		}
		return -1;
	}
}
