import { z } from "zod";

/** The channels a chat scenario can arrive on (docs/agent-activity.md section 7). Matches InteractionChannel in packages/contracts. */
export const ScenarioChannel = z.enum(["whatsapp", "live_chat", "email"]);
export type ScenarioChannel = z.infer<typeof ScenarioChannel>;

const sentenceCase = (t: string) => /^[A-Z]/.test(t.trim());

/** channels.yaml: the channel display labels and the customer burst thresholds and wording. */
export const ChannelsFile = z.object({
  labels: z.object({ whatsapp: z.string().min(1), live_chat: z.string().min(1), email: z.string().min(1) }),
  burst: z.object({
    /** At least 2: the contract's CustomerBurst.count starts at 2. */
    minMessages: z.number().int().min(2).max(20),
    windowSec: z.number().int().min(1).max(600),
    text: z
      .string()
      .refine((t) => t.includes("{count}") && t.includes("{duration}"), "burst.text must contain {count} and {duration}")
      .refine(sentenceCase, "burst.text is sentence case and starts with a capital letter"),
    second: z.string().min(1),
    seconds: z.string().min(1),
  }),
});
export type ChannelsFile = z.infer<typeof ChannelsFile>;

/** "The customer sent 4 messages in 20 seconds. ..." from channels.yaml burst.text. */
export function burstText(file: Pick<ChannelsFile, "burst">, count: number, seconds: number): string {
  const duration = `${seconds} ${seconds === 1 ? file.burst.second : file.burst.seconds}`;
  return file.burst.text.replaceAll("{count}", String(count)).replaceAll("{duration}", duration);
}
