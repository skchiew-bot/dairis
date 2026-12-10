import { useCallback, useEffect, useRef, useState } from "react";
import type { AirisPanel, ArticulatedSend, ArticulatorCheck, ArticulatorStyle, DraftAdvisories, NextStepFlag, ResponseValidation } from "@dairis/contracts";
import { adviseDraft, checkDraft } from "../../api/client";
import { blockView, canSend, edit, initialDraft, receive, sendBlockedBy, startRewriteCheck, useRewriteFlag, type Block, type DraftState } from "./draft";

/**
 * Binds the pure draft state machine in draft.ts to the composer and POST /v1/chats/:id/messages/check.
 * State lives in a ref as well as React state so a late result is compared with the draft as it is now.
 */
export function useDraft(chatId: string, panel: AirisPanel | null, busy: boolean, consolidationOn = false, articulatorOn = false, onKeep?: (draftHash: string) => void, nextStepOn = false) {
  const [draft, setDraft] = useState<DraftState>(() => initialDraft(chatId, ""));
  const ref = useRef(draft);
  const apply = useCallback((next: DraftState) => { ref.current = next; setDraft(next); }, []);

  /** Which suggested version the agent put in the reply box; the next send carries it. The API decides whether the tag applies. */
  const [mark, setMark] = useState<ArticulatedSend | null>(null);

  const block: Block | null = panel?.block ?? null;
  const blockKey = block ? `${block.original}\u0000${block.rewrite}` : "";
  // The composer opens with the API's draft for the next step. While a block is showing it keeps the blocked original: the rewrite waits in the preview.
  const prefill = block ? block.original : panel?.agentDraft ?? "";
  useEffect(() => { setMark(null); apply(initialDraft(chatId, prefill)); }, [chatId, panel?.step, blockKey, panel?.agentDraft, apply]); // eslint-disable-line react-hooks/exhaustive-deps

  const setText = useCallback((text: string) => apply(edit(ref.current, text)), [apply]);

  /** Response validation (5.6) from the last draft check, with the chat and text it ran on. */
  const [checked, setChecked] = useState<{ chatId: string; text: string; validation: ResponseValidation | null } | null>(null);
  /** Use Rewrite: puts the rewrite in the composer and asks the API to check it. Never sends. */
  const applyRewrite = useCallback(async (rewrite: string) => {
    const { state, request } = startRewriteCheck(ref.current, rewrite);
    if (!request) return;
    apply(state);
    const r = await checkDraft(request.chatId, request.text);
    const outcome = r.ok ? { result: r.data.check.result, reason: r.data.check.reason, rewrite: r.data.check.rewrite } : { result: "error" as const };
    if (r.ok) setChecked({ chatId: request.chatId, text: request.text, validation: r.data.validation });
    apply(receive(ref.current, request, outcome));
  }, [apply]);

  /**
   * Rule-based advice from the advise route, never a model call (LM4: typing must not cost tokens). Asked after a short pause in typing.
   * One answer drives both reply consolidation (FR5 questions, FR6 exception) and the Articulator AI strip.
   */
  const [adv, setAdv] = useState<{ chatId: string; text: string; advisories: DraftAdvisories; articulator: ArticulatorCheck | null; nextStep: NextStepFlag | null } | null>(null);
  const text = draft.text;
  const adviseOn = consolidationOn || articulatorOn || nextStepOn;
  useEffect(() => {
    if (!adviseOn || !text.trim() || busy) return;
    let live = true;
    const t = setTimeout(() => {
      void adviseDraft(chatId, text).then((r) => { if (live && r.ok) setAdv({ chatId, text, advisories: r.data.advisories, articulator: r.data.articulator, nextStep: r.data.nextStep }); });
    }, 500);
    return () => { live = false; clearTimeout(t); };
  }, [chatId, text, adviseOn, busy]);
  const fresh = adv && adv.chatId === chatId && adv.text === text ? adv : null;
  const advisories = consolidationOn && fresh ? fresh.advisories : null;
  /** No Next Step: the API's answer for this exact draft, or null while no answer has come back yet. `answered` tells the two apart. */
  const nextStep = nextStepOn && fresh ? fresh.nextStep : null;
  const nextStepAnswered = nextStepOn && !!fresh;

  /** The send went out or is held: the composer empties. */
  const clear = useCallback(() => { setMark(null); apply(initialDraft(chatId, "")); }, [apply, chatId]);
  /** Edit on a held reply, Add Questions, a presenter draft or a version: put text in the composer. */
  const fill = useCallback((t: string, style?: ArticulatedSend["style"]) => { setMark(style ? { style } : null); apply(initialDraft(chatId, t)); }, [apply, chatId]);

  /** Articulator AI: the strip reads the articulator part of the same advise answer. */
  const [kept, setKept] = useState<string[]>([]);
  const [chip, setChip] = useState<{ hash: string; style: ArticulatorStyle } | null>(null);
  useEffect(() => { setKept([]); setChip(null); }, [chatId]);
  const current = articulatorOn && fresh ? fresh.articulator : null;
  const hidden = !!current && kept.includes(current.draftHash);
  const shown = current && !hidden ? current : null;
  const selected: ArticulatorStyle | null = shown && shown.fit !== "easy"
    ? (chip && chip.hash === shown.draftHash && shown.versions.some((v) => v.style === chip.style) ? chip.style : shown.recommended ?? shown.versions[0]?.style ?? null)
    : null;
  const selectChip = (style: ArticulatorStyle) => { if (shown) setChip({ hash: shown.draftHash, style }); };
  const useVersion = (style: ArticulatorStyle, versionText: string) => fill(versionText, style);
  const keepMine = () => { if (!current) return; setKept((k) => [...k, current.draftHash]); onKeep?.(current.draftHash); };

  const ctx = { block, busy };
  return {
    draft,
    block,
    text: draft.text,
    setText,
    applyRewrite,
    /** The draft check's validation for this chat (5.6); the composer keeps it beside the text it ran on. */
    checked: checked && checked.chatId === chatId ? checked : null,
    advisories,
    nextStep,
    nextStepAnswered,
    clear,
    fill,
    articulator: shown,
    articulatorSelected: selected,
    selectChip,
    useVersion,
    keepMine,
    articulated: mark,
    sendBlockedBy: sendBlockedBy(draft, ctx),
    canSend: canSend(draft, ctx),
    useRewrite: useRewriteFlag(draft, block),
    view: blockView(draft, block),
  };
}
