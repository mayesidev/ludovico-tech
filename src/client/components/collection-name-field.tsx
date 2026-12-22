import { LoaderCircle } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { api } from "../api";
import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "./ui/combobox";
import { Label } from "./ui/label";

interface CollectionSuggestion {
  id: string;
  name: string;
}

export function CollectionNameField({
  label,
  onChange,
  value,
}: {
  label?: string;
  onChange: (value: string) => void;
  value: string;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CollectionSuggestion[] | null>([]);
  const [suggestionsRequested, setSuggestionsRequested] = useState(false);
  const inputId = useId();
  const descriptionId = useId();
  const fieldLabel = label ?? "Collection (optional)";
  const searching = results === null;
  const collections = results ?? [];
  const suggestionsOpen = suggestionsRequested && collections.length > 0;

  useEffect(() => {
    if (!query) return;

    let cancelled = false;
    const timeout = window.setTimeout(() => {
      void api
        .collectionSuggestions(query)
        .catch(() => ({ collections: [] }))
        .then(({ collections }) => {
          if (!cancelled) setResults(collections);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [query]);

  function updateQuery(nextQuery: string) {
    if (nextQuery === query) return;
    setQuery(nextQuery);
    setResults(nextQuery ? null : []);
  }

  return (
    <Combobox<CollectionSuggestion>
      filter={null}
      inputValue={value}
      items={collections}
      itemToStringLabel={(collection) => collection.name}
      open={suggestionsOpen}
      onOpenChange={setSuggestionsRequested}
      onInputValueChange={(next, { reason }) => {
        if (reason === "input-change") updateQuery(next.trim());
        else if (reason === "item-press") updateQuery("");
        else return;
        onChange(next);
      }}
    >
      <div>
        <Label
          className={label ? "mb-2" : "sr-only"}
          htmlFor={inputId}
          variant={label ? "field" : "default"}
        >
          {fieldLabel}
        </Label>
        <span className="sr-only" id={descriptionId}>
          Choose an existing collection or enter a new collection name.
        </span>
        <div className="relative">
          <ComboboxInput
            aria-busy={searching}
            aria-describedby={descriptionId}
            aria-label={fieldLabel}
            id={inputId}
            onBlur={() => {
              if (!suggestionsOpen) setSuggestionsRequested(false);
            }}
            placeholder={label ? "Optional" : fieldLabel}
          />
          {searching && (
            <LoaderCircle
              aria-hidden="true"
              className="pointer-events-none absolute top-3 right-3 animate-spin text-text-muted"
              size={18}
            />
          )}
        </div>
        <ComboboxContent>
          <ComboboxList>
            {(collection: CollectionSuggestion) => (
              <ComboboxItem key={collection.id} value={collection}>
                {collection.name}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </div>
    </Combobox>
  );
}
