import { useState, useMemo, useRef, useEffect } from "react";
import { Loader2, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { findPlaces, type Place } from "@/lib/places";
import type { ZipTable } from "@/lib/zip-table";
import { cn } from "@/lib/utils";
import { toast } from "@/hooks/use-toast";
import { useLatest } from "@/hooks/use-latest";
import { useMapPresence } from "@/lib/map-presence";
import { track } from "@/lib/analytics";

const KIND_LABELS = { state: "State", metro: "Metro", city: "City", county: "County" } as const;
/** A ZIP, or a ZIP+4 whose last four digits are ignored. */
const ZIP = /^\d{1,5}(-\d{0,4})?$/;

interface SearchBoxProps {
  onSearch: (zipCode: string, trigger: number) => void;
  onSearchSubmit?: () => void;
  /** Null until the ZIP details arrive. A search made before then waits for them. */
  store: ZipTable | null;
  onPlaceSearch?: (place: Place | null) => void;
  dropUp?: boolean;
}

export function SearchBox({ onSearch, onSearchSubmit, store, onPlaceSearch, dropUp = false }: SearchBoxProps) {
  const [searchValue, setSearchValue] = useState("");
  const searchTrigger = useRef(0);
  const [open, setOpen] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLFormElement>(null);
  const { visible } = useMapPresence();

  const typed = searchValue.trim();
  const suggestions = useMemo(
    () => (!store || !typed || ZIP.test(typed) ? [] : findPlaces(store, typed, 8)),
    [store, typed],
  );
  const listOpen = open && suggestions.length > 0;

  useEffect(() => {
    if (!open || !visible) return;
    const onDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, visible]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setSearchValue(/^\d*$/.test(value.trim()) ? value.replace(/\D/g, "").slice(0, 5) : value);
    setActive(0);
    setOpen(true);
    setWaiting(false);
    if (!value.trim()) onPlaceSearch?.(null);
  };

  const pick = (place: Place) => {
    setSearchValue(place.name);
    setOpen(false);
    onPlaceSearch?.(place);
  };

  const search = () => {
    // The ZIP at the end of an address is the only part of it a map of ZIPs can use.
    const zip = ZIP.test(typed) ? typed : typed.match(/\b\d{5}(-\d{4})?$/)?.[0];
    if (zip) {
      setOpen(false);
      onPlaceSearch?.(null);
      // A new trigger repeats the camera move, even for the same ZIP.
      onSearch(zip.split("-")[0].padStart(5, "0"), ++searchTrigger.current);
    } else if (suggestions.length > 0) pick(suggestions[Math.min(active, suggestions.length - 1)]);
    else {
      toast({ title: `No match for "${typed}"`, description: "Try a city, county, metro or state name, or a ZIP code." });
      // The typed text says what search should learn next. A digit may be an address and an @ an email, so neither is sent.
      track("search", { search_type: "place", found: false, search_term: /[\d@]/.test(typed) ? undefined : typed.slice(0, 40) });
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSearchSubmit?.();
    if (!typed) return;
    if (store) search();
    else setWaiting(true);
  };

  const searchRef = useLatest(search);
  useEffect(() => {
    if (!waiting || !store) return;
    setWaiting(false);
    searchRef.current();
  }, [waiting, store, searchRef]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      setOpen(false);
      return;
    }
    if (!suggestions.length || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    e.preventDefault();
    if (!open) {
      setOpen(true);
      return;
    }
    const step = e.key === "ArrowDown" ? 1 : -1;
    setActive((i) => (i + step + suggestions.length) % suggestions.length);
  };

  return (
    <form id="zip-search" ref={rootRef} onSubmit={handleSubmit}
      className="flex items-center gap-2 w-full min-w-0 group">
      <div className="relative flex-1 min-w-0">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-dashboard-text-secondary" />
        <Input type="text" placeholder="ZIP, city or metro" value={searchValue}
          onChange={handleInputChange} onKeyDown={handleKeyDown}
          onFocus={e => { e.currentTarget.select(); setOpen(true); }}
          onClick={e => e.currentTarget.select()} className="pl-10 w-full" role="combobox"
          aria-expanded={listOpen} aria-controls="search-suggestions"
          aria-activedescendant={listOpen ? `search-opt-${active}` : undefined} aria-autocomplete="list"
          aria-label="Search by ZIP code, city, county, metro or state" />
        {listOpen && (
          <ul
            id="search-suggestions"
            role="listbox"
            className={cn(
              "absolute z-50 right-0 w-max min-w-full max-w-[18rem] rounded-md border border-border bg-popover py-1 shadow-lg",
              dropUp ? "bottom-full mb-1" : "top-full mt-1",
            )}
          >
            {suggestions.map((place, i) => (
              <li
                key={place.kind + place.name}
                id={`search-opt-${i}`}
                role="option"
                aria-selected={i === active}
                onPointerDown={(e) => { e.preventDefault(); pick(place); }}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  "flex cursor-pointer items-baseline gap-3 px-3 py-1.5 text-sm",
                  i === active && "bg-accent text-accent-foreground",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{place.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{KIND_LABELS[place.kind]}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Button type="submit" variant="outline" size="sm" className="relative flex-shrink-0" aria-label="Search"
        aria-busy={waiting}>
        <span className={waiting ? "invisible" : undefined}>Search</span>
        {waiting && <Loader2 className="absolute h-4 w-4 animate-spin" aria-hidden="true" />}
      </Button>
    </form>
  );
}
