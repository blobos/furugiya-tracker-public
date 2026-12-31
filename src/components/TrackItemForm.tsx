/**
 * The add-a-listing-by-URL form (§T99).
 *
 * Before §T99 this markup was the body of a modal that only the header's
 * "Track Item URL" button could open. The user asked for it to be a **page** in the
 * menu instead, so the body was lifted out of the dialog into this component and is
 * now rendered by `TrackItemPage` — **one** definition, not a copy. The dialog shell
 * went away with its only opener (`isAddModalOpen`); the interaction did not: the
 * same five fields, the same `onSubmit` handler (`handleAddCustomListing`) and the
 * same `newCustom*` state in `App.tsx` are what this renders.
 */
import React from "react";
import { BrandEntry } from "../data/catalog";
import { PlatformType } from "../types";

/** The five values the form edits. Owned by `App.tsx`, passed down unchanged. */
export interface TrackItemDraft {
  url: string;
  title: string;
  platform: PlatformType;
  price: string;
  brand: string;
}

interface TrackItemFormProps {
  draft: TrackItemDraft;
  /** One setter per field, so each stays the `useState` hook `App.tsx` already owns. */
  onChange: {
    url: (value: string) => void;
    title: (value: string) => void;
    platform: (value: PlatformType) => void;
    price: (value: string) => void;
    brand: (value: string) => void;
  };
  /** The brand catalogue the brand `<select>` lists (the bundled `MASTER_CATALOG`). */
  brands: BrandEntry[];
  onSubmit: (event: React.FormEvent) => void;
  /** The Cancel action. The page omits it — there is nothing to dismiss to. */
  onCancel?: () => void;
  cancelLabel?: string;
  submitLabel?: string;
  /** Gives the submit button a stable id for the DOM-level checks. */
  submitId?: string;
}

export const TrackItemForm: React.FC<TrackItemFormProps> = ({
  draft,
  onChange,
  brands,
  onSubmit,
  onCancel,
  cancelLabel = "Cancel",
  submitLabel = "Add to Unified Feed",
  submitId,
}) => (
  <form onSubmit={onSubmit} className="space-y-3.5">
    <div>
      <label className="block text-xs font-semibold text-slate-300 mb-1">Listing URL</label>
      <input
        type="url"
        required
        placeholder="https://jp.mercari.com/item/m..."
        value={draft.url}
        onChange={(e) => onChange.url(e.target.value)}
        className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100 focus:outline-none focus:border-blue-500"
      />
    </div>

    <div>
      <label className="block text-xs font-semibold text-slate-300 mb-1">Item Title / Description</label>
      <input
        type="text"
        required
        placeholder="e.g. 19AW Draped Gabardine Coat"
        value={draft.title}
        onChange={(e) => onChange.title(e.target.value)}
        className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100 focus:outline-none focus:border-blue-500"
      />
    </div>

    <div className="grid grid-cols-2 gap-3">
      <div>
        <label className="block text-xs font-semibold text-slate-300 mb-1">Platform</label>
        <select
          value={draft.platform}
          onChange={(e) => onChange.platform(e.target.value as PlatformType)}
          className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100"
        >
          <option value="mercari">Mercari Japan</option>
          <option value="rakuten">Rakuten Used</option>
          <option value="kindal">Kindal</option>
          <option value="trefac">Trefac Style</option>
        </select>
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-300 mb-1">Price (¥ JPY)</label>
        <input
          type="number"
          value={draft.price}
          onChange={(e) => onChange.price(e.target.value)}
          className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100 font-mono"
        />
      </div>
    </div>

    <div>
      <label className="block text-xs font-semibold text-slate-300 mb-1">Brand</label>
      <select
        value={draft.brand}
        onChange={(e) => onChange.brand(e.target.value)}
        className="w-full px-3 py-2 bg-[#171b26] border border-[#273146] rounded-lg text-xs text-slate-100"
      >
        {brands.map((b) => (
          <option key={b.id} value={b.name}>{b.name}</option>
        ))}
      </select>
    </div>

    <div className="pt-2 flex justify-end gap-2">
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 rounded-lg bg-[#1a202e] hover:bg-[#252d40] text-slate-300 text-xs font-medium"
        >
          {cancelLabel}
        </button>
      )}
      <button
        type="submit"
        id={submitId}
        className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-md"
      >
        {submitLabel}
      </button>
    </div>
  </form>
);

