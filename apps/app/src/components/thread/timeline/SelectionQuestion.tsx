import { useRef, useState, type KeyboardEvent } from "react";
import { ActivityMotion } from "@bb/shared-ui/activity-motion";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { Textarea } from "@bb/shared-ui/textarea";
import {
  useAppCommandHandler,
  useAppCommandShortcut,
} from "@/components/commands/AppCommandProvider";
import { useVoiceInput } from "@/hooks/useVoiceInput";
import { transcribeVoiceInput } from "@/lib/api";

export function SelectionQuestion({
  onSend,
  onAddToDraft,
  onReplyInSideChat,
  onFinish,
}: {
  onSend: (question: string) => Promise<void>;
  onAddToDraft: (question: string) => void;
  onReplyInSideChat?: (question: string) => Promise<void>;
  onFinish: () => void;
}) {
  const [question, setQuestion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const form = useRef<HTMLDivElement>(null);
  const shortcut = useAppCommandShortcut("composer.voice.toggle");
  const voice = useVoiceInput({
    recordingKey: null,
    onTranscribe: async ({ file, signal }) =>
      (await transcribeVoiceInput(file, undefined, signal)).text,
    onTranscript: (text) =>
      setQuestion((current) =>
        current && !/\s$/.test(current) ? `${current} ${text}` : current + text,
      ),
  });
  useAppCommandHandler(
    "composer.voice.toggle",
    () => {
      if (!submitting.current && !voice.isProcessing && voice.isSupported) {
        if (voice.isRecording) voice.stop("insert");
        else void voice.start();
      }
      return true;
    },
    500,
    true,
    ({ target }) =>
      target instanceof Node && form.current?.contains(target) === true,
  );

  const submit = async (action: "send" | "draft" | "side") => {
    if (submitting.current || voice.isListening) return;
    const text = question.trim();
    if (action === "draft") {
      onAddToDraft(text);
      onFinish();
      return;
    }
    const send = action === "send" ? onSend : onReplyInSideChat;
    if (!send || (action === "send" && !text)) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    let errorMessage: string | null = null;
    try {
      await send(text);
    } catch (failure) {
      errorMessage =
        failure instanceof Error ? failure.message : String(failure);
    }
    submitting.current = false;
    setPending(false);
    if (errorMessage !== null) setError(errorMessage);
    else if (form.current !== null) onFinish();
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!isNonImeKey(event, "Enter") || event.shiftKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || (event.ctrlKey && event.altKey)) return;
    void submit(event.altKey ? "side" : event.ctrlKey ? "draft" : "send");
  };
  const blocked = pending || voice.isListening;
  const voiceLabel = voice.isProcessing
    ? "Transcribing voice input"
    : voice.isRecording
      ? "Recording voice input"
      : "Dictation ready";
  return (
    <div ref={form} className="w-80 max-w-[calc(100vw-2rem)] space-y-1">
      <div className="flex items-start gap-0.5">
        <Textarea
          rows={1}
          aria-label="Ask about selection"
          aria-keyshortcuts={
            voice.isSupported ? shortcut?.ariaKeyshortcuts : undefined
          }
          placeholder="Ask about selection…"
          className="min-h-8 max-h-40 min-w-0 flex-1 resize-none border-0 bg-transparent px-1.5 py-1 shadow-none [field-sizing:content]"
          value={question}
          readOnly={pending}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        {voice.isSupported && (shortcut || voice.isListening) ? (
          <span
            role="status"
            className="flex h-8 shrink-0 items-center gap-1 px-1.5 text-muted-foreground"
          >
            <ActivityMotion
              motion="spin"
              active={voice.isProcessing}
              icon={
                voice.isProcessing
                  ? "Spinner"
                  : voice.isRecording
                    ? "Square"
                    : "Mic"
              }
              iconClassName="size-4"
              aria-hidden="true"
            />
            <span className="sr-only">{voiceLabel}</span>
            {shortcut ? (
              <kbd className="text-xs" aria-hidden="true">
                {shortcut.label}
              </kbd>
            ) : null}
          </span>
        ) : null}
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-8"
          aria-label="Send to chat"
          aria-keyshortcuts="Enter"
          disabled={blocked || !question.trim()}
          onClick={() => void submit("send")}
        >
          <Icon name="ArrowUp" className="size-4" />
        </Button>
      </div>
      <div className="flex items-center gap-1 px-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-6 text-xs"
          aria-keyshortcuts="Control+Enter"
          disabled={blocked}
          onClick={() => void submit("draft")}
        >
          Add to draft
        </Button>
        {onReplyInSideChat ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-6 text-xs"
            aria-keyshortcuts="Alt+Enter"
            disabled={blocked}
            onClick={() => void submit("side")}
          >
            Reply in side chat
          </Button>
        ) : null}
      </div>
      {error || voice.microphoneWarning || voice.failedRecordings.length > 0 ? (
        <p role="alert" className="px-1.5 text-xs text-destructive">
          {error ??
            voice.microphoneWarning ??
            "Could not transcribe the recording. Try again."}
        </p>
      ) : null}
    </div>
  );
}
