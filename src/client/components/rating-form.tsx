import { useId, useState } from "react";
import { api } from "../api";
import type { RunAction } from "../types";
import { RatingSlider } from "./rating-slider";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";

export function RatingForm({
  busy,
  movieId,
  personal = false,
  run,
}: {
  busy: boolean;
  movieId: string;
  personal?: boolean;
  run: RunAction;
}) {
  const [score, setScore] = useState(2.5);
  const [phrase, setPhrase] = useState("");
  const [attempted, setAttempted] = useState(false);
  const phraseId = useId();
  const phraseErrorId = useId();
  const phraseMissing = !personal && !phrase.trim();
  const showError = attempted && phraseMissing;
  const submit = personal ? api.ratePersonally : api.rate;

  return (
    <form
      className="rating-surface mt-5 grid w-full border sm:mt-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setAttempted(true);
        if (phraseMissing) return;
        void run(
          () => submit(movieId, score, phrase.trim()),
          () => {
            setAttempted(false);
            setScore(2.5);
            setPhrase("");
          },
          { refreshOnConflict: true },
        );
      }}
    >
      <div className="px-5 pt-4 pb-2 lg:pb-4">
        <RatingSlider disabled={busy} onChange={setScore} value={score} />
      </div>
      <div className="flex min-w-0 flex-col justify-center px-5 pb-4 lg:pt-4 lg:pl-0">
        <Label className="sr-only" htmlFor={phraseId}>
          Custom rating phrase ({personal ? "optional" : "required"})
        </Label>
        <Input
          aria-describedby={showError ? phraseErrorId : undefined}
          aria-invalid={showError}
          id={phraseId}
          value={phrase}
          onChange={(event) => setPhrase(event.target.value)}
          placeholder={personal ? "Optional phrase" : "whats?"}
          maxLength={120}
          required={!personal}
          disabled={busy}
        />
        {showError && (
          <p
            className="mt-2 text-sm text-danger"
            id={phraseErrorId}
            role="alert"
          >
            Add the custom rating phrase.
          </p>
        )}
      </div>
      <Button variant="rating" type="submit" disabled={busy}>
        {personal ? "Save My Rating" : "Rate It"}
      </Button>
    </form>
  );
}
