/**
 * The Track-an-item page (§T99).
 *
 * The user's request was *"for item 4, just add it as a new page and link to it in the
 * menu"* — so this is shape **(a)**: the form is rendered **inline as a page**, not a
 * modal that opens itself on entry. That was possible because §T99 lifted the form's
 * body out of the dialog into `TrackItemForm.tsx`; the dialog's own chrome (backdrop,
 * close button, Escape-to-dismiss) was the only thing that could not follow, and a page
 * does not want it.
 *
 * **One definition, two things it is not.** `TrackItemForm` is the only markup of the
 * five fields — this page and the old dialog are not two implementations, the dialog is
 * gone and this replaced it. The state (`newCustomUrl` …) and the submit handler
 * (`handleAddCustomListing`) still live in `App.tsx`, unchanged, so "add a listing"
 * behaves exactly as it did from the header button.
 */
import React from "react";
import { Plus } from "lucide-react";
import { BrandEntry } from "../data/catalog";
import { PlatformType } from "../types";
import { TrackItemDraft, TrackItemForm } from "./TrackItemForm";

interface TrackItemPageProps {
  draft: TrackItemDraft;
  onChange: {
    url: (value: string) => void;
    title: (value: string) => void;
    platform: (value: PlatformType) => void;
    price: (value: string) => void;
    brand: (value: string) => void;
  };
  brands: BrandEntry[];
  onSubmit: (event: React.FormEvent) => void;
}

export const TrackItemPage: React.FC<TrackItemPageProps> = ({
  draft,
  onChange,
  brands,
  onSubmit,
}) => (
  <div id="track-item-view" className="max-w-xl">
    <div className="p-6 rounded-xl bg-[#141824] border border-[#232a3b]">
      <div className="flex items-start gap-3">
        <Plus className="w-5 h-5 text-blue-400 mt-0.5 shrink-0" />
        <div>
          <h2 className="text-lg font-bold text-slate-100">Track an item</h2>
          {/* The old dialog's one-line explanation, unchanged in substance: the form
              adds a row to this browser's feed, it does not schedule a re-scan. */}
          <p className="text-xs text-slate-400 mt-1 max-w-3xl">
            Paste any Mercari, Rakuten, or Consignment item URL to track its price in your
            unified feed.
          </p>
        </div>
      </div>

      <div className="mt-5">
        <TrackItemForm
          draft={draft}
          onChange={onChange}
          brands={brands}
          onSubmit={onSubmit}
          submitId="btn-track-item-submit"
        />
      </div>
    </div>
  </div>
);