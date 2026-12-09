/**
 * The Brands page (TASKS.md §T74) — the UI half of the brands split.
 *
 * §T73 built the API and the one derivation source. This is the screen the user
 * asked for: *"i'll need an interface to add/remove brands, i'm guessing will have
 * input fields of example links for each site"* (2026-11-17).
 *
 * Three surfaces, which is all this card delivers:
 *
 * 1. **The list** — every brand with its target count and listing count, and a box
 *    that narrows it (50 brands is enough that scrolling alone annoys).
 * 2. **The add form** — one row per platform showing *the URL that will be
 *    searched*, fed by `POST /api/brands/preview`. That route exists because the
 *    card's hard constraint is "do not re-implement URL derivation in the
 *    frontend": `GET /api/brands/{id}/derived-targets` needs a saved id, and an
 *    unsaved brand has none, so the only alternative to a new server route was a
 *    second derivation in the client — the exact drift §T73's acceptance (c) test
 *    guards. Nothing here computes a URL; it renders `target.url` or `target.reason`.
 * 3. **The delete** — the API's own pre-write counts, with listing deletion a
 *    separate opt-in that names its row count and defaults **off**.
 *
 * **§T75 added the other two surfaces to this page, not to a second one.**
 * The original card was list + add + edit + overrides + validation + delete, and
 * three cards on this board recently closed Done with zero commits — large cards
 * are the ones that stall. §T74 landed list + add + delete; §T75 is the rest:
 *
 * 4. **The edit form** — the *same* form pre-filled from a `GET /api/brands` row and
 *    saved with `PATCH /api/brands/{id}`, reporting which targets were re-derived,
 *    added and removed. It reuses {@link BrandFormFields}, {@link PlatformPreview} and
 *    the one preview effect with the add form; the two differences are the verb and the
 *    pre-fill, both passed in.
 * 5. **Per-platform URL overrides** — one input per platform row. A pasted URL wins
 *    over the derived one; the row is visibly marked **Overridden**; clearing it
 *    returns the row to derivation and the row says so before the save.
 *
 * The only preview difference between add and edit is that **edit sends the saved overrides
 * with every preview**, so the rows it shows are the rows a save would write. That is why
 * §T75 fixed a T73 defect first (`POST /api/brands/preview` used to ignore overrides) —
 * see `brandsPage.ts`'s T75 section.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { notifierApi } from '../utils/notifierApi';
import {
  BrandFormKey,
  BrandPreview,
  BrandPullState,
  BrandRow,
  BrandUpdate,
  DeleteImpact,
  DerivedTarget,
  brandPayloadFromDraft,
  canOptIntoListings,
  childCount,
  deleteButtonLabel,
  describeBrandFamily,
  describeBrandList,
  describeChildDetachment,
  describeDeleteImpact,
  describeDeleteResult,
  describeKeywordFinding,
  describeLastPulled,
  describeListingDeletion,
  describePullScope,
  describeSaveChangesSentence,
  describeTargetDeletion,
  draftFromRow,
  emptyBrandDraft,
  emptyOverrideDraft,
  filterBrandRows,
  invalidOverridePlatforms,
  isStalePreview,
  listingOptInLabel,
  overridesFromDraft,
  overridesFromRow,
  parentIdOf,
  platformsFromDraft,
  platformsForSave,
  pullBlocker,
  pullBrandId,
  pullButtonLabel,
  pullStateLabel,
  pullStateOf,
  countPastedPlatforms,
  saveBlocker,
  tallyTargets,
} from '../utils/brandsPage';
import { BrandFormFields, ParentPicker, PlatformPreview } from './BrandForm';

/**
 * How long the form waits after a keystroke before asking the API for a preview.
 *
 * The preview is a `POST` to our own backend, so it is cheap — but a fetch per
 * keystroke would mean a dozen in flight while someone types a brand name, and
 * the answers could land out of order. 250 ms is long enough to collapse a burst
 * of typing and short enough that the URLs feel live, which is what acceptance
 * (c) asks for.
 */
const PREVIEW_DEBOUNCE_MS = 250;

/**
 * The platform vocabulary a brand with no server answer yet is said to have.
 *
 * Only used to give an EMPTY add form its six override boxes before the first preview
 * lands. It is not a URL rule and it derives nothing; the real list comes from
 * `preview.platforms`. `GET /api/brands/{id}/derived-targets` serves the same eight.
 */
const FALLBACK_PLATFORMS = [
  'mercari',
  'rakuten',
  'kindal',
  'vector_park',
  'trefac',
  'bazzstore',
  '2ndstreet',
  'ragtag',
] as const;

interface Banner {
  kind: 'ok' | 'error' | 'info';
  text: string;
}

/**
 * §T86: `onBrandsChanged` is how the FEED's brand dropdown learns that this page wrote
 * something. It is called after a successful create, edit or delete — the three places this
 * page already re-reads its own list — so a brand added here appears in the feed's dropdown
 * **without reloading the app** (acceptance c). Optional: the page is still usable on its own.
 */
export const BrandsPage: React.FC<{ onBrandsChanged?: () => void }> = ({ onBrandsChanged }) => {
  /* --- the list ---------------------------------------------------------- */
  const [rows, setRows] = useState<BrandRow[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [banner, setBanner] = useState<Banner | null>(null);

  /* --- the add form ------------------------------------------------------ */
  const [draft, setDraft] = useState<Record<BrandFormKey, string>>(emptyBrandDraft);
  const [preview, setPreview] = useState<BrandPreview | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [saving, setSaving] = useState(false);
  /** The user's explicit "save it anyway" for a hard keyword rejection (§T73's `force`). */
  const [force, setForce] = useState(false);
  /**
   * §T88: the umbrella parent the ADD form would save.
   *
   * Held as an id, not a name, because that is what the API stores — resolving a name here
   * and an id there would be two answers to "which brand is this". `null` is a root, which
   * is also what an untouched form means.
   */
  const [parentDraft, setParentDraft] = useState<number | null>(null);
  /**
   * The sequence of the newest preview request. Answers for an older sequence are
   * discarded whole (`isStalePreview`), so a slow response for "Hende" can never
   * overwrite the rows for the full name typed after it.
   */
  const previewSeq = useRef(0);

  /* --- the add form's overrides (§T75) ----------------------------------- */
  /**
   * One override box per platform, blank = "derive". Add mode starts blank; the two are
   * the same state machine, which is why there is one form and not two.
   */
  const [overrideDraft, setOverrideDraft] = useState<Record<string, string>>({});

  /* --- the edit form (§T75) ---------------------------------------------- */
  /** The row being edited, or `null` when the add form owns the screen. */
  const [editing, setEditing] = useState<BrandRow | null>(null);
  const [editDraft, setEditDraft] = useState<Record<BrandFormKey, string>>(emptyBrandDraft);
  const [editOverrideDraft, setEditOverrideDraft] = useState<Record<string, string>>({});
  /** What the API says is stored — the "saved" half of every override classification. */
  const [editSavedOverrides, setEditSavedOverrides] = useState<Record<string, string>>({});
  /**
   * §T80: platforms the user has explicitly turned OFF in this edit session ("Not scanned").
   *
   * This is the one thing `editOverrideDraft` cannot express: a blank box means both
   * "never pasted anything, keep deriving" and "I just cleared this". The button that clears
   * the box records the platform here, which is what lets an edit remove a platform without
   * every untouched derived row being removed with it.
   */
  const [editClearedPlatforms, setEditClearedPlatforms] = useState<string[]>([]);
  const [editPreview, setEditPreview] = useState<BrandPreview | null>(null);
  const [editPreviewing, setEditPreviewing] = useState(false);
  const [editPreviewError, setEditPreviewError] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  /**
   * §T88: the umbrella parent the EDIT form would save, seeded from the row's own
   * `parent_id` by `startEdit()`. Separate from `parentDraft` so opening the edit form
   * cannot change what the add form is about to create, and vice versa.
   */
  const [editParentId, setEditParentId] = useState<number | null>(null);
  const [editForce, setEditForce] = useState(false);
  const [editError, setEditError] = useState('');
  const editPreviewSeq = useRef(0);

  /* --- the Pull control (§T85) ------------------------------------------- */
  /**
   * What *this client* knows about a pull it just started, keyed by brand id.
   *
   * The server's own record (`row.pull_state`) is the truth and is read by `pullStateOf`;
   * this map only covers the gap between the click and the next list read — the 202, or
   * the 409 the route refused with. `done` is never written here from a click: only the
   * server's answer can say a scan finished.
   */
  const [pullLocal, setPullLocal] = useState<Record<number, { state: BrandPullState; message: string; targets: number }>>({});
  /**
   * The poll for a started pull. A brand pull is seconds-to-minutes of browser work, so the
   * row is re-read every few seconds while one is in flight and stops as soon as the server
   * says `done`/`failed` — the poll is what turns `running` into a real outcome rather than
   * a spinner that never resolves.
   */
  const pullPoll = useRef<number | null>(null);
  const pullPollRounds = useRef(0);

  /* --- the delete dialog ------------------------------------------------- */
  const [deleteTarget, setDeleteTarget] = useState<BrandRow | null>(null);
  const [impact, setImpact] = useState<DeleteImpact | null>(null);
  const [impactError, setImpactError] = useState('');
  const [impactLoading, setImpactLoading] = useState(false);
  /** Defaults to OFF, always: the primary button must never be able to destroy listings. */
  const [deleteListings, setDeleteListings] = useState(false);
  const [deleting, setDeleting] = useState(false);

  /* -------------------------------------------------------------------------
   * (a) Load the catalogue
   * -----------------------------------------------------------------------*/

  const loadBrands = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError('');
    const answer = await notifierApi.listBrands(signal);
    if (signal?.aborted) return;
    if (answer.networkError) {
      setLoadError(
        `Could not reach the backend (${answer.networkError}). The catalogue lives behind /api/brands.`
      );
      setRows([]);
    } else if (answer.status !== null && answer.status >= 400) {
      // A 404 here means this backend predates §T73 — say that instead of
      // rendering an empty list, which would read as "you have no brands".
      setLoadError(
        answer.status === 404
          ? 'This backend has no /api/brands route, so it predates the brand catalogue (§T73).'
          : `The catalogue request failed with HTTP ${answer.status}.`
      );
      setRows([]);
    } else {
      setRows(Array.isArray(answer.data) ? answer.data : []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadBrands(controller.signal);
    return () => controller.abort();
  }, [loadBrands]);

  /* -------------------------------------------------------------------------
   * (b)/(c) The live preview — the API derives, this page renders
   *
   * Every field that can move a URL is in `draft`, and `brandPayloadFromDraft()`
   * builds the *same* body `submit` sends, so what is shown and what is written
   * come from one function. The effect debounces, and an answer older than the
   * newest request is dropped whole rather than merged.
   * -----------------------------------------------------------------------*/

  /**
   * The platform list, from the server's own answer so the override boxes are named by the
   * API rather than guessed. The fallback names the same eight for the moment before the
   * first preview lands.
   */
  const platforms = useMemo<readonly string[]>(
    () =>
      Array.isArray(preview?.platforms) && preview.platforms.length > 0
        ? preview.platforms
        : FALLBACK_PLATFORMS,
    [preview]
  );

  /**
   * The add form's body: `brandPayloadFromDraft()` plus the pasted URLs — and, from §T80,
   * the **platform set those URLs imply**.
   *
   * `overrides` and `platforms` both come from the same inputs, which is the card's whole
   * model: a row with a URL is enabled *with that URL*, a blank row is not created at all.
   * `platformsFromDraft()` returns `null` when nothing is pasted, so a form left blank
   * still sends "every platform" and `POST` behaves exactly as it did before §T80.
   */
  const payload = useMemo(
    () => ({
      ...brandPayloadFromDraft(draft, force),
      overrides: overridesFromDraft(overrideDraft, platforms),
      platforms: platformsFromDraft(overrideDraft, platforms),
      // §T88: the umbrella link, sent only once the user has chosen one. A `parent_id` of
      // `null` is OMITTED rather than sent, so an untouched form sends exactly the body it
      // sent before this card — `POST` reads an absent key as "a root", which is the same
      // thing, and the two bodies staying byte-identical is what keeps the preview honest.
      ...(parentDraft === null ? {} : { parent_id: parentDraft }),
    }),
    [draft, force, overrideDraft, platforms, parentDraft]
  );
  const payloadKey = useMemo(() => JSON.stringify(payload), [payload]);

  useEffect(() => {
    const seq = previewSeq.current + 1;
    previewSeq.current = seq;
    setPreviewing(true);
    setPreviewError('');

    const timer = window.setTimeout(async () => {
      const answer = await notifierApi.previewBrand(JSON.parse(payloadKey));
      // A newer keystroke has already issued a newer request, so this answer is for
      // a draft nobody is looking at any more: discard it rather than merge it.
      if (isStalePreview(seq, previewSeq.current)) return;
      setPreviewing(false);
      if (answer.networkError) {
        setPreviewError(`Could not reach the backend: ${answer.networkError}`);
        setPreview(null);
        return;
      }
      if (answer.status !== null && answer.status >= 400) {
        setPreviewError(
          // 404 = the route is missing; 400 = the body was rejected. Different
          // actions ("upgrade the server" vs "fix the form"), so they read differently.
          answer.status === 404
            ? 'This backend has no /api/brands/preview route, so the live URL preview is unavailable.'
            : `The preview request failed with HTTP ${answer.status}.`
        );
        setPreview(null);
        return;
      }
      setPreview(answer.data);
    }, PREVIEW_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [payloadKey]);

  /* -------------------------------------------------------------------------
   * Derived view state
   * -----------------------------------------------------------------------*/

  const filtered = useMemo(() => filterBrandRows(rows, query), [rows, query]);
  const targets: DerivedTarget[] = useMemo(() => preview?.targets ?? [], [preview]);
  const tally = useMemo(() => tallyTargets(targets), [targets]);
  const finding = useMemo(() => describeKeywordFinding(preview?.keyword_review), [preview]);
  const blocker = useMemo(
    () => saveBlocker(draft.name, finding, force),
    [draft.name, finding, force]
  );

  /**
   * Whether the form has anything worth previewing.
   *
   * A blank draft genuinely previews to eight "no URL" rows, because the server is
   * honest about a brand that does not exist yet. Rendering those eight amber rows
   * on first paint would read as eight errors before the user has done anything, so
   * a blank form shows the hint instead — the rows appear with the first character
   * in any field that can move a URL.
   *
   * §T80 adds the other trigger: a **pasted URL on its own** is a complete brand.
   * A user following the card's own workflow ("paste existing search links that fit
   * the brand") types a name and one URL, and that URL has to make the platform rows
   * appear even before the keyword does.
   */
  const hasDerivableInput =
    ['name', 'japanese_name', 'keyword', 'mercari_brand_ids'].some(
      (key) => String(draft[key as BrandFormKey] ?? '').trim().length > 0
    ) || countPastedPlatforms(overrideDraft, platforms) > 0;

  const setField = (key: BrandFormKey, value: string) => {
    setDraft((current) => ({ ...current, [key]: value }));
    // Turning `force` back off when the keyword changes is deliberate: the tick
    // acknowledged *one* refused keyword, not whatever is typed next.
    if (key === 'keyword') setForce(false);
  };

  const resetForm = () => {
    setDraft(emptyBrandDraft());
    setForce(false);
    setPreview(null);
    setPreviewError('');
    setOverrideDraft({});
    // §T88: a cleared form is a root, so the umbrella link is cleared with it.
    setParentDraft(null);
  };

  /** Typing in an override box. Blank = "derive again", so add mode needs no clear button. */
  const setAddOverride = (platform: string, value: string) => {
    setOverrideDraft((current) => ({ ...current, [platform.toLowerCase()]: value }));
  };

  /* -------------------------------------------------------------------------
   * (T75) The edit form — the SAME preview, pre-filled, saved with PATCH
   *
   * One difference from the add form, and it is the whole point: the body carries the
   * overrides in their inputs, so every row shown here is a row a save would write. A
   * cleared input sends `""`, which the API reads as "derive this one again".
   * -----------------------------------------------------------------------*/

  const editPlatforms = useMemo<readonly string[]>(
    () =>
      Array.isArray(editPreview?.platforms) && editPreview.platforms.length > 0
        ? editPreview.platforms
        : Object.keys(editSavedOverrides),
    [editPreview, editSavedOverrides]
  );

  const editPayload = useMemo(
    () => ({
      ...{ ...brandPayloadFromDraft(editDraft, editForce), name: editDraft.name.trim() },
      // §T88: the umbrella link. On PATCH, `null` is a MEANINGFUL value ("make this a
      // root"), so it is always sent — unlike the add form's body, where an absent key and
      // `null` are the same thing. Sending it every time is what makes "detach" reachable.
      parent_id: editParentId,
      overrides: overridesFromDraft(editOverrideDraft, editPlatforms),
      // §T80 (g): PATCH can add or remove a platform, and this is the body that does it.
      // `platformsForSave()` is deliberately NOT `platformsFromDraft()`: an existing brand
      // may have a derived target with a blank box, and sending only the boxes would delete
      // it as a side effect of editing the name. It sends the union of the boxes and the
      // already-enabled platforms, minus the rows the user explicitly cleared.
      platforms: platformsForSave(
        editOverrideDraft,
        editPlatforms,
        editing?.platforms ?? null,
        editClearedPlatforms
      ),
    }),
    [editDraft, editForce, editOverrideDraft, editPlatforms, editing, editClearedPlatforms,
     editParentId]
  );
  const editPayloadKey = useMemo(() => JSON.stringify(editPayload), [editPayload]);

  useEffect(() => {
    // Only poll the API while an edit is open: this effect must not fetch for a brand
    // nobody is editing.
    if (!editing) return;
    const seq = editPreviewSeq.current + 1;
    editPreviewSeq.current = seq;
    setEditPreviewing(true);
    setEditPreviewError('');

    const timer = window.setTimeout(async () => {
      const answer = await notifierApi.previewBrand(JSON.parse(editPayloadKey));
      if (isStalePreview(seq, editPreviewSeq.current)) return;
      setEditPreviewing(false);
      if (answer.networkError) {
        setEditPreviewError(`Could not reach the backend: ${answer.networkError}`);
        setEditPreview(null);
        return;
      }
      if (answer.status !== null && answer.status >= 400) {
        setEditPreviewError(
          answer.status === 404
            ? 'This backend has no /api/brands/preview route, so the live URL preview is unavailable.'
            : `The preview request failed with HTTP ${answer.status}.`
        );
        setEditPreview(null);
        return;
      }
      setEditPreview(answer.data);
    }, PREVIEW_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [editing, editPayloadKey]);

  /**
   * Open a brand for editing.
   *
   * Pre-filled from the catalogue row the list already holds — `GET /api/brands` serves
   * `target_url_overrides` on every row (verified on the real route), so no second fetch is
   * needed and the saved-vs-draft distinction is real from the first paint.
   */
  const startEdit = (row: BrandRow) => {
    const saved = overridesFromRow(row, Object.keys(row.target_url_overrides ?? {}));
    setEditing(row);
    setEditDraft(draftFromRow(row));
    setEditSavedOverrides(saved);
    // The inputs open holding what is STORED, so the box shows the override that is in
    // force and `overrideStatus()` reads the untouched pair (`saved === draft`) as
    // `overridden`. Emptying a box is therefore an explicit act — the clear — which the
    // classifier turns into `clearing` and the row says so in words.
    setEditOverrideDraft({ ...saved });
    setEditPreview(null);
    setEditPreviewError('');
    setEditForce(false);
    setEditError('');
    // A fresh edit session starts with nothing explicitly turned off: the platform set that
    // opens is the one stored on the row, so a save that touches nothing must not remove a
    // platform (§T80's union rule in `platformsForSave()`).
    setEditClearedPlatforms([]);
    // §T88: seed the umbrella picker from the row itself, so an untouched edit form saves
    // the relationship it opened with rather than silently making the brand a root.
    setEditParentId(parentIdOf(row) ?? null);
    setBanner(null);
    editPreviewSeq.current = 0;
    window.setTimeout(() => {
      document
        .getElementById('brand-edit-panel')
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }, 0);
  };

  const cancelEdit = () => {
    if (editSaving) return;
    setEditing(null);
    setEditPreview(null);
    setEditPreviewError('');
    setEditError('');
    setEditClearedPlatforms([]);
  };

  const setEditField = (key: BrandFormKey, value: string) => {
    setEditDraft((current) => ({ ...current, [key]: value }));
    if (key === 'keyword') setEditForce(false);
  };

  const setEditOverride = (platform: string, value: string) => {
    const key = platform.toLowerCase();
    setEditOverrideDraft((current) => ({ ...current, [key]: value }));
    // Typing (or Deriving) a URL for a cleared row re-enables it, so the explicit clear must
    // be withdrawn — otherwise "I cleared Kindal, then pasted a Kindal URL" would save a
    // Kindal override the platform set says is off.
    if (String(value ?? '').trim()) {
      setEditClearedPlatforms((current) => current.filter((name) => name !== key));
    }
  };

  /**
   * "Not scanned": blank the box AND record the platform as explicitly turned off.
   *
   * The second half is what §T80 needs. A blank box alone is ambiguous (see
   * `editClearedPlatforms`), and `platformsForSave()` subtracts exactly this list from the
   * union — so this button removes the platform, while leaving a derived platform's box
   * alone keeps it.
   */
  const clearEditOverride = (platform: string) => {
    const key = platform.toLowerCase();
    setEditOverrideDraft((current) => ({ ...current, [key]: '' }));
    setEditClearedPlatforms((current) => (current.includes(key) ? current : [...current, key]));
  };

  const editFinding = useMemo(
    () => describeKeywordFinding(editPreview?.keyword_review),
    [editPreview]
  );
  const editBlocker = useMemo(
    () => saveBlocker(editDraft.name, editFinding, editForce),
    [editDraft.name, editFinding, editForce]
  );
  const badOverrides = useMemo(
    () => invalidOverridePlatforms(editOverrideDraft, editPlatforms),
    [editOverrideDraft, editPlatforms]
  );

  /* -------------------------------------------------------------------------
   * (b) Save a new brand
   *
   * The gate is `blocker` — blank name, or a hard rejection the user has not
   * explicitly forced. It is checked here as well as in the button's `disabled`,
   * because a form can be submitted with Enter and a disabled attribute is not a
   * guarantee.
   * -----------------------------------------------------------------------*/

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (blocker || saving) return;
    setSaving(true);
    setBanner(null);

    // The SAME body the preview just used, `force` included — so a save writes
    // exactly the URLs that were on screen a moment ago.
    const answer = await notifierApi.createBrand(payload);
    setSaving(false);

    if (answer.networkError) {
      setBanner({ kind: 'error', text: `Could not reach the backend: ${answer.networkError}` });
      return;
    }
    if (answer.status === 409) {
      setBanner({
        kind: 'error',
        // §T75 made editing reachable, so the honest advice is now "edit it" rather
        // than the T74-era "editing is a different card".
        text: 'A brand with that name already exists. Use Edit on that row instead of adding a second one.',
      });
      return;
    }
    if (answer.status === 400) {
      // The API refused the body. Its `keyword_review` is the reason, and the
      // preview has almost certainly already shown it — but a 400 must still be
      // visible rather than a silent no-op.
      const review = describeKeywordFinding(answer.data?.keyword_review);
      setBanner({
        kind: 'error',
        text:
          (answer.data && typeof answer.data.error === 'string' && answer.data.error) ||
          review?.detail ||
          'The backend refused this brand.',
      });
      return;
    }
    if (answer.status !== 201 && answer.status !== 200) {
      setBanner({
        kind: 'error',
        text: `Creating the brand failed with HTTP ${answer.status ?? '—'}.`,
      });
      return;
    }

    const created = answer.data?.brand;
    const createdName =
      (created && typeof created.name === 'string' && created.name) || draft.name.trim();
    const failed = Number(answer.data?.failed ?? 0) || 0;
    setBanner({
      kind: 'ok',
      text: failed > 0
        // The save worked; some platforms could not derive. Say both, so "saved"
        // is not read as "every platform is now scanning".
        ? `Added ${createdName}. ${failed} platform${failed === 1 ? '' : 's'} could not derive a URL — see the rows above.`
        : `Added ${createdName}.`,
    });
    resetForm();
    await loadBrands();
    // §T86 (c): the feed's dropdown is now one brand out of date. Tell it, so the brand added
    // here is in the menu without an app reload.
    onBrandsChanged?.();
  };

  /* -------------------------------------------------------------------------
   * (b) Save an EDIT — and report what changed, from the API's own answer
   *
   * The banner is `describeSaveChangesSentence()`: the API's `fields` and its
   * `targets.added` / `targets.removed`, so "re-derived, added, removed" is read off
   * the response rather than inferred from what the user typed.
   * -----------------------------------------------------------------------*/

  const submitEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    const id = editing?.id;
    if (typeof id !== 'number' || editBlocker || editSaving) return;
    if (badOverrides.length > 0) {
      setEditError(
        `An override must be an absolute http(s) URL. Fix ${badOverrides.join(', ')} first.`
      );
      return;
    }
    setEditSaving(true);
    setEditError('');
    setBanner(null);

    // The SAME body the edit preview just used — so the save writes the URLs on screen.
    const answer = await notifierApi.updateBrand(id, editPayload);
    setEditSaving(false);

    if (answer.networkError) {
      setEditError(`Could not reach the backend: ${answer.networkError}`);
      return;
    }
    if (answer.status === 409) {
      setEditError('Another brand already has that name. Rename it first, or edit that one.');
      return;
    }
    if (answer.status === 400) {
      const review = describeKeywordFinding(
        (answer.data as BrandUpdate | null)?.keyword_review ?? null
      );
      setEditError(
        (answer.data && typeof answer.data.error === 'string' && answer.data.error) ||
          review?.detail ||
          'The backend refused this edit.'
      );
      return;
    }
    if (answer.status !== 200) {
      setEditError(`Saving the edit failed with HTTP ${answer.status ?? '—'}.`);
      return;
    }

    const body = (answer.data ?? null) as BrandUpdate | null;
    setBanner({ kind: 'ok', text: describeSaveChangesSentence(body, editing?.name) });
    // The saved answer is the new baseline: an override that was just written must read
    // "Overridden" from now on, not "Override (unsaved)".
    if (body?.brand) {
      const saved = overridesFromRow(body.brand, Object.keys(editOverrideDraft));
      setEditSavedOverrides(saved);
      // Re-seed the boxes from what the server now holds, so the just-written override
      // reads "Overridden" rather than "unsaved" (see `startEdit`).
      setEditOverrideDraft({ ...saved });
      setEditing(body.brand);
      setEditDraft(draftFromRow(body.brand));
      setEditForce(false);
      // The save's own answer is the new baseline: whatever was "cleared" is now reflected in
      // `body.brand.platforms`, so the explicit list is stale and must not be applied again.
      setEditClearedPlatforms([]);
    }
    await loadBrands();
    // §T86 (c): a rename or a platform change edits what the dropdown should offer.
    onBrandsChanged?.();
  };

  /* -------------------------------------------------------------------------
   * (T85) Pull this brand — ONE scan, refused if one is already running
   *
   * The route answers 202 (started), 409 `busy` (a scan or another pull is running) or
   * 409 `skipped` (nothing scannable). All three are rendered as words on the row: a
   * refused pull must not look like a start, and a started pull must not look like a
   * finish. `done`/`failed` only ever come from the server's `pull_state` afterwards.
   * -----------------------------------------------------------------------*/

  const stopPullPoll = () => {
    if (pullPoll.current !== null) {
      window.clearInterval(pullPoll.current);
      pullPoll.current = null;
    }
    pullPollRounds.current = 0;
  };

  useEffect(() => stopPullPoll, []);

  /**
   * Re-read the catalogue until the server reports an outcome for every in-flight pull.
   *
   * Bounded (60 rounds ~ 5 min at 5 s) so a backend that never records a state cannot spin
   * the page for ever; the button keeps its last known state after that, which is honest.
   */
  const startPullPoll = () => {
    if (pullPoll.current !== null) return;
    pullPollRounds.current = 0;
    pullPoll.current = window.setInterval(async () => {
      pullPollRounds.current += 1;
      const answer = await notifierApi.listBrands();
      if (!answer.networkError && Array.isArray(answer.data)) {
        setRows(answer.data);
        const stillRunning = answer.data.some((row) => pullStateOf(row) === 'running');
        if (!stillRunning || pullPollRounds.current > 60) stopPullPoll();
      } else if (pullPollRounds.current > 60) {
        stopPullPoll();
      }
    }, 5000);
  };

  const pullNow = async (row: BrandRow) => {
    const id = pullBrandId(row);
    if (id === null) return;
    const blocked = pullBlocker(row);
    if (blocked) {
      setBanner({ kind: 'error', text: blocked });
      return;
    }
    const name = String(row.name ?? '').trim() || 'this brand';
    const scannable = Number(row.scannable_target_count ?? 0) || 0;

    // Optimistic `running`, with the target count the server's own aggregate reported, so
    // the row says what is happening during the round-trip. Never `done`.
    setPullLocal((current) => ({
      ...current,
      [id]: { state: 'running', message: '', targets: scannable },
    }));
    const answer = await notifierApi.scanBrand(id);

    if (answer.networkError) {
      setPullLocal((current) => ({
        ...current,
        [id]: { state: 'failed', message: `Could not reach the backend: ${answer.networkError}`, targets: 0 },
      }));
      return;
    }
    if (answer.status === 202 || answer.status === 200) {
      const targets = Number(answer.data?.target_count ?? scannable) || 0;
      setPullLocal((current) => ({
        ...current,
        [id]: { state: 'running', message: '', targets },
      }));
      // The outcome is the server's; `startPullPoll()` is what turns this into done/failed.
      startPullPoll();
      return;
    }
    // 409 busy / 409 skipped / 404: refused, and the reason is the body's sentence.
    const reason =
      (typeof answer.data?.message === 'string' && answer.data.message) ||
      (typeof answer.data?.error === 'string' && answer.data.error) ||
      (answer.status === 409
        ? 'A scan is already running. Wait for it to finish, then pull this brand.'
        : `The pull was refused (HTTP ${answer.status ?? '—'}).`);
    setPullLocal((current) => ({
      ...current,
      [id]: { state: 'failed', message: reason, targets: 0 },
    }));
    // The page-level banner carries a refusal too: pressing two brands in a row is the
    // case where the second row's own line can be scrolled out of view.
    setBanner({ kind: 'error', text: `${name}: ${reason}` });
  };

  /**
   * The state a row renders: the server's record, with this client's in-flight knowledge
   * laid over it. The server wins once it has something to say (`done`/`failed`), so a
   * stale optimistic `running` cannot outlive the scan it belongs to.
   */
  const pullStateFor = (row: BrandRow): BrandPullState => {
    const serverState = pullStateOf(row);
    const id = pullBrandId(row);
    const local = id === null ? undefined : pullLocal[id];
    if (serverState === 'done' || serverState === 'failed') return serverState;
    if (local?.state === 'failed') return 'failed';
    if (local?.state === 'running') return 'running';
    return serverState;
  };

  /** The row a label is read from: the server's sentence, or this client's refusal. */
  const pullRowFor = (row: BrandRow): BrandRow => {
    const id = pullBrandId(row);
    const local = id === null ? undefined : pullLocal[id];
    if (!local || !local.message) return row;
    const serverState = pullStateOf(row);
    // A local failure survives until the server reports an outcome of its own.
    if (serverState === 'done' || serverState === 'failed') return row;
    return { ...row, pull_state: local.state, pull_message: local.message };
  };

  /* -------------------------------------------------------------------------
   * (e) Delete — the counts come first, from the API's own dry run
   * -----------------------------------------------------------------------*/

  const openDelete = async (row: BrandRow) => {
    setDeleteTarget(row);
    setImpact(null);
    setImpactError('');
    // OFF on every open. Re-opening a dialog must never inherit a previous tick.
    setDeleteListings(false);
    if (typeof row.id !== 'number') {
      setImpactError('This row has no id, so it cannot be deleted.');
      return;
    }
    setImpactLoading(true);
    const answer = await notifierApi.deleteBrand(row.id, { dryRun: true });
    setImpactLoading(false);
    if (answer.networkError) {
      setImpactError(`Could not reach the backend: ${answer.networkError}`);
      return;
    }
    if (answer.status !== null && answer.status >= 400) {
      setImpactError(
        answer.status === 404
          ? 'The backend does not know this brand any more.'
          : `Reading the delete impact failed with HTTP ${answer.status}.`
      );
      return;
    }
    setImpact(answer.data);
  };

  const closeDelete = () => {
    if (deleting) return; // a write in flight: do not let the dialog vanish under it
    setDeleteTarget(null);
    setImpact(null);
    setImpactError('');
    setDeleteListings(false);
  };

  const confirmDelete = async () => {
    const id = deleteTarget?.id;
    if (typeof id !== 'number' || deleting) return;
    setDeleting(true);
    const answer = await notifierApi.deleteBrand(id, { deleteListings });
    setDeleting(false);

    if (answer.networkError) {
      setImpactError(`Could not reach the backend: ${answer.networkError}`);
      return;
    }
    if (answer.status !== null && answer.status >= 400) {
      setImpactError(`The delete failed with HTTP ${answer.status}.`);
      return;
    }
    setBanner({ kind: 'ok', text: describeDeleteResult(answer.data) });
    setDeleteTarget(null);
    setImpact(null);
    setDeleteListings(false);
    await loadBrands();
    // §T86 (c): a deleted brand must leave the feed's dropdown too.
    onBrandsChanged?.();
  };

  /* -------------------------------------------------------------------------
   * Render
   * -----------------------------------------------------------------------*/

  const saveDisabled = blocker !== null || saving || previewing;

  return (
    <div id="brands-view" className="space-y-6">
      {/* Header + the one line that says what this page is for. */}
      <div className="p-5 rounded-xl bg-[#141824] border border-[#232a3b]">
        <h2 className="text-lg font-bold text-slate-100 flex items-center gap-2">
          <Search className="w-5 h-5 text-blue-400" />
          Brands
        </h2>
        <p className="text-xs text-slate-400 mt-1 max-w-3xl">
          The catalogue every listing is filed under. Adding a brand derives one search target
          per platform from it; removing one stops those searches without touching the listings
          already stored.
        </p>
        <p className="text-[11px] text-slate-500 mt-1 max-w-3xl">
          <strong className="text-slate-300">Pull now</strong> scans exactly one brand&apos;s
          targets, on the platforms it is set up for — never a full sweep. One scan runs at a
          time: a pull pressed while one is running is refused with the reason, not queued.
        </p>
      </div>

      {banner && (
        <div
          id="brands-banner"
          role="status"
          className={`px-3 py-2 rounded-xl border text-xs flex items-start gap-2 ${
            banner.kind === 'ok'
              ? 'bg-emerald-950/40 border-emerald-600/40 text-emerald-200'
              : banner.kind === 'error'
                ? 'bg-rose-950/40 border-rose-600/40 text-rose-200'
                : 'bg-blue-950/40 border-blue-600/40 text-blue-200'
          }`}
        >
          {banner.kind === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          )}
          <span className="flex-1">{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="p-0.5 rounded hover:bg-white/10"
            aria-label="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* (a) THE LIST                                                        */}
      {/* ------------------------------------------------------------------ */}
      <div className="p-4 sm:p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[16rem]">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" aria-hidden="true" />
            <input
              id="input-brand-filter"
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter brands (e.g. a name, its kana)"
              aria-label="Filter the brand catalogue"
              className="w-full pl-9 pr-8 py-2 bg-[#0f131c] border border-[#273146] rounded-lg text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-blue-500"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2 top-2 p-0.5 rounded text-slate-500 hover:text-slate-200"
                aria-label="Clear the filter"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <button
            type="button"
            id="btn-brands-refresh"
            onClick={() => void loadBrands()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-[#181e2b] hover:bg-[#232b3d] disabled:opacity-50 border border-[#2b354c] text-slate-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        <p id="brands-list-summary" className="text-[11px] font-mono text-slate-500">
          {loading
            ? 'Loading the catalogue…'
            : describeBrandList(filtered.length, rows.length, query)}
        </p>

        {loadError && (
          <div className="px-3 py-2 rounded-lg bg-amber-950/40 border border-amber-600/40 text-xs text-amber-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{loadError}</span>
          </div>
        )}

        {!loading && !loadError && filtered.length === 0 && (
          <p className="px-3 py-6 text-center text-xs text-slate-500">
            {rows.length === 0
              ? 'The catalogue is empty. Add the first brand below.'
              : `No brand matches “${query}”.`}
          </p>
        )}

        {!loadError && filtered.length > 0 && (
          <div className="overflow-x-auto">
            <table id="brands-table" className="w-full text-xs border-collapse">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-wider font-mono text-slate-500 border-b border-[#1f2638]">
                  <th className="py-2 pr-3 font-medium">Brand</th>
                  <th className="py-2 px-3 font-medium text-right">Targets</th>
                  <th className="py-2 px-3 font-medium text-right">Listings</th>
                  {/* §T85: when this brand's targets were last visited (the aggregate
                      the server computes from `targets.last_scanned_at`). */}
                  <th className="py-2 px-3 font-medium text-right">Last pulled</th>
                  {/* §T85: the manual pull, and its real state under it. */}
                  <th className="py-2 px-3 font-medium text-right">Pull</th>
                  {/* §T75: the edit affordance T74 deliberately left out. */}
                  <th className="py-2 pl-3 font-medium text-right">Edit</th>
                  <th className="py-2 pl-3 font-medium text-right">Remove</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((row, index) => {
                  const targetCount = Number(row.target_count ?? 0) || 0;
                  const listingCount = Number(row.listing_count ?? 0) || 0;
                  const inactive = row.is_active === 0 || row.is_active === false;
                  const label = String(row.name ?? '').trim() || '(unnamed row)';
                  // §T85: the pull's four states, and the words for them.
                  const pullId = pullBrandId(row);
                  const pullState = pullStateFor(row);
                  const pullBlockerText = pullBlocker(row);
                  const pullLabel = pullStateLabel(
                    pullState,
                    pullRowFor(row),
                    pullId === null ? undefined : pullLocal[pullId]?.targets
                  );
                  const pullScope = describePullScope(row);
                  const pullBusy = pullState === 'running';
                  return (
                    <tr
                      key={`${row.id ?? 'row'}-${index}`}
                      className="border-b border-[#191f2c] hover:bg-[#181e2b]/60"
                    >
                      <td className="py-2 pr-3">
                        <span className="font-semibold text-slate-100">{label}</span>
                        {row.japanese_name && (
                          <span className="ml-2 text-slate-500 font-jp">{row.japanese_name}</span>
                        )}
                        {/* §T88: the family, on the row itself — `› Parent` for a child, `3 lines`
                            for a parent, and nothing for a lonely root. Rendered only when
                            `describeBrandFamily()` has something to say, so a flat catalogue
                            does not gain a second line of noise on every row. */}
                        {describeBrandFamily(row) !== '' && (
                          <span
                            className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-violet-500/10 border border-violet-500/30 text-violet-300 font-mono"
                            title={
                              row.parent_name
                                ? `Part of the ${row.parent_name} umbrella`
                                : `Umbrella for ${childCount(row)} brand(s)`
                            }
                          >
                            {describeBrandFamily(row)}
                          </span>
                        )}
                        {inactive && (
                          <span className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-slate-700/40 border border-slate-600/40 text-slate-400 font-mono">
                            inactive
                          </span>
                        )}
                      </td>
                      {/* The two counts this card exists to show. `toLocaleString`
                          so 1,204 does not read as 1204 next to a 42. */}
                      <td className="py-2 px-3 text-right font-mono text-slate-300">
                        {targetCount.toLocaleString('en-US')}
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-slate-300">
                        {listingCount.toLocaleString('en-US')}
                      </td>
                      {/* §T85 (f): when this brand's own targets were last visited —
                          the server's `MAX(last_scanned_at)`, never a browser guess. */}
                      <td
                        id={`brand-last-pulled-${row.id ?? index}`}
                        className="py-2 px-3 text-right text-[11px] text-slate-400 whitespace-nowrap"
                      >
                        {describeLastPulled(row.last_scanned_at)}
                      </td>
                      {/* §T85 (b): the pull control and its honest state underneath.
                          `data-state` is the four-state contract, and the line under the
                          button is the server's own sentence (counts, or the reason it
                          failed) — a green tick with no number is what this avoids. */}
                      <td className="py-2 px-3 text-right">
                        {pullId === null ? (
                          <span className="text-[11px] text-slate-500">—</span>
                        ) : (
                          <div
                            className="inline-flex flex-col items-end gap-0.5"
                            data-state={pullState}
                          >
                            <button
                              type="button"
                              id={`btn-pull-brand-${pullId}`}
                              onClick={() => void pullNow(row)}
                              disabled={Boolean(pullBlockerText) || pullBusy}
                              title={pullBlockerText || pullScope}
                              aria-label={`Pull ${label} now`}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold border disabled:opacity-50 disabled:cursor-not-allowed ${
                                pullState === 'failed'
                                  ? 'bg-rose-950/40 hover:bg-rose-900/60 border-rose-700/40 text-rose-200'
                                  : pullState === 'done'
                                    ? 'bg-emerald-950/40 hover:bg-emerald-900/60 border-emerald-700/40 text-emerald-200'
                                    : 'bg-blue-950/40 hover:bg-blue-900/60 border-blue-700/40 text-blue-200'
                              }`}
                            >
                              {pullBusy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : pullState === 'failed' ? (
                                <AlertTriangle className="w-3 h-3" />
                              ) : pullState === 'done' ? (
                                <CheckCircle2 className="w-3 h-3" />
                              ) : (
                                <RefreshCw className="w-3 h-3" />
                              )}
                              {pullButtonLabel(pullState)}
                            </button>
                            {/* What a press would scan, so the button never implies a
                                sweep; while running, the live target count. */}
                            {pullState === 'idle' && pullScope && (
                              <span className="text-[10px] text-slate-500">{pullScope}</span>
                            )}
                            {(pullState === 'running' || pullState === 'done' || pullState === 'failed') && (
                              <span
                                id={`brand-pull-detail-${pullId}`}
                                role={pullState === 'failed' ? 'alert' : 'status'}
                                className={`text-[10px] max-w-[18rem] text-left ${
                                  pullState === 'failed' ? 'text-rose-300' : 'text-slate-400'
                                }`}
                              >
                                {pullLabel.detail || pullLabel.text}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="py-2 pl-3 text-right">
                        <button
                          type="button"
                          id={`btn-edit-brand-${row.id ?? index}`}
                          onClick={() => startEdit(row)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-[#181e2b] hover:bg-[#232b3d] border border-[#2b354c] text-slate-200 disabled:opacity-50"
                          aria-label={`Edit ${label}`}
                        >
                          <Pencil className="w-3 h-3" />
                          Edit
                        </button>
                      </td>
                      <td className="py-2 pl-3 text-right">
                        <button
                          type="button"
                          onClick={() => void openDelete(row)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold bg-rose-950/40 hover:bg-rose-900/60 border border-rose-700/40 text-rose-200"
                          aria-label={`Remove ${label}`}
                        >
                          <Trash2 className="w-3 h-3" />
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ------------------------------------------------------------------ */}
      {/* (b)/(c) THE ADD FORM + the live per-platform preview                */}
      {/* ------------------------------------------------------------------ */}
      <form
        id="brand-add-form"
        onSubmit={(event) => void submit(event)}
        className="p-4 sm:p-5 rounded-xl bg-[#141824] border border-[#232a3b] space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
              <Plus className="w-4 h-4 text-emerald-400" />
              Add a brand
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5 max-w-2xl">
              <strong>Paste one search URL per site.</strong> A row with a URL is scanned with
              exactly that URL — its own filters and exclusions included. Leave a row blank and
              that site is not scanned for this brand at all. <strong>Derive</strong> fills a row
              from the brand name when you would rather not look the URL up. Nothing is saved
              until you press Add.
            </p>
          </div>
          <button
            type="button"
            onClick={resetForm}
            disabled={saving}
            className="shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-[#181e2b] hover:bg-[#232b3d] border border-[#2b354c] text-slate-300 disabled:opacity-50"
          >
            Clear
          </button>
        </div>

        {/* The SIX FIELDS, the keyword validation and the platform rows all come from
            `BrandForm.tsx` — the same components the edit form renders (§T75 reuses
            them; the markup was moved, not copied). This form supplies the state. */}
        <BrandFormFields
          idPrefix="brand"
          draft={draft}
          onChange={setField}
          finding={finding}
          previewing={previewing}
          force={force}
          onForce={setForce}
        />

        {/* §T88: where this new brand sits in the catalogue. Optional — left on
            "Top level" it saves exactly the body this form sent before the card. */}
        <ParentPicker
          idPrefix="brand"
          rows={rows}
          current={null}
          parentId={parentDraft}
          onChange={setParentDraft}
          disabled={saving}
        />

        <PlatformPreview
          idPrefix="brand"
          targets={targets}
          tally={tally}
          overrideDraft={overrideDraft}
          savedOverrides={{}}
          hasDerivableInput={hasDerivableInput}
          previewing={previewing}
          previewError={previewError}
          emptyHint="Type a brand name and the URLs appear here as you type."
          onOverrideChange={setAddOverride}
          onClearOverride={(platform) => setAddOverride(platform, '')}
        />

        {/* The submit row. The button's disabled state IS the "cannot save past a
            hard rejection without noticing" rule; `submit()` re-checks it because
            Enter can submit a form without the button being clicked. */}
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="submit"
            id="btn-add-brand"
            disabled={saveDisabled}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed text-white"
          >
            {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
            Add brand
          </button>
          {blocker === 'name' && (
            <span id="brand-save-blocked" className="text-[11px] text-slate-500">
              A brand name is required.
            </span>
          )}
          {blocker === 'keyword' && (
            <span id="brand-save-blocked" className="text-[11px] text-rose-300">
              Fix the keyword, or tick “Save it anyway”.
            </span>
          )}
        </div>
      </form>

      {/* ------------------------------------------------------------------ */}
      {/* (T75) THE EDIT FORM — the same form, pre-filled, saved with PATCH   */}
      {/* ------------------------------------------------------------------ */}
      {editing && (
        <form
          id="brand-edit-form"
          onSubmit={(event) => void submitEdit(event)}
          className="p-4 sm:p-5 rounded-xl bg-[#141824] border border-blue-700/40 space-y-4"
        >
          <div id="brand-edit-panel" className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-100 flex items-center gap-2">
                <Pencil className="w-4 h-4 text-blue-400" />
                Editing {String(editing.name ?? '').trim() || 'this brand'}
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5 max-w-2xl">
                Change the name, Japanese name or keyword and the URLs below update as you
                type. A pasted URL in a platform row is what that site is scanned with; a row
                that is already scanned keeps its target whether or not you paste anything.
                <strong> Not scanned</strong> removes a site. Saving reports what changed.
              </p>
            </div>
            <button
              type="button"
              onClick={cancelEdit}
              disabled={editSaving}
              className="shrink-0 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold bg-[#181e2b] hover:bg-[#232b3d] border border-[#2b354c] text-slate-300 disabled:opacity-50"
            >
              Close
            </button>
          </div>

          {editError && (
            <div
              id="brand-edit-error"
              role="alert"
              className="px-3 py-2 rounded-lg bg-rose-950/40 border border-rose-600/40 text-[11px] text-rose-200 flex items-start gap-2"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{editError}</span>
            </div>
          )}

          <BrandFormFields
            idPrefix="brand-edit"
            draft={editDraft}
            onChange={setEditField}
            finding={editFinding}
            previewing={editPreviewing}
            force={editForce}
            onForce={setEditForce}
          />

          {/* §T88: the umbrella link, editable here and nowhere else — a brand can be
              moved under a different parent, or detached to top level, in one save.
              `parent_id` is ALWAYS sent from this form (see `editPayload`), because here
              `null` means "make it a root" rather than "no opinion". */}
          <ParentPicker
            idPrefix="brand-edit"
            rows={rows}
            current={editing}
            parentId={editParentId}
            onChange={setEditParentId}
            disabled={editSaving}
          />

          <PlatformPreview
            idPrefix="brand-edit"
            targets={editPreview?.targets ?? []}
            tally={tallyTargets(editPreview?.targets ?? [])}
            overrideDraft={editOverrideDraft}
            savedOverrides={editSavedOverrides}
            hasDerivableInput
            previewing={editPreviewing}
            previewError={editPreviewError}
            emptyHint="The backend has not answered yet."
            onOverrideChange={setEditOverride}
            onClearOverride={clearEditOverride}
          />

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="submit"
              id="btn-save-brand-edit"
              disabled={
                editBlocker !== null ||
                editSaving ||
                editPreviewing ||
                badOverrides.length > 0
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white"
            >
              {editSaving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              Save changes
            </button>
            <button
              type="button"
              onClick={cancelEdit}
              disabled={editSaving}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-[#1a202e] hover:bg-[#252d40] text-slate-300 disabled:opacity-50"
            >
              Cancel
            </button>
            {editBlocker === 'name' && (
              <span className="text-[11px] text-slate-500">A brand name is required.</span>
            )}
            {editBlocker === 'keyword' && (
              <span className="text-[11px] text-rose-300">
                Fix the keyword, or tick “Save it anyway”.
              </span>
            )}
            {badOverrides.length > 0 && (
              <span className="text-[11px] text-rose-300">
                An override must start with http:// or https:// — check {badOverrides.join(', ')}.
              </span>
            )}
          </div>
        </form>
      )}

      {/* ------------------------------------------------------------------ */}
      {/* (e) THE DELETE DIALOG — counts first, listings a separate opt-in     */}
      {/* ------------------------------------------------------------------ */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm"
          onClick={closeDelete}
        >
          <div
            id="brand-delete-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="brand-delete-title"
            className="bg-[#11141d] border border-[#262f44] rounded-2xl max-w-lg w-full p-5 space-y-3 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <h3
                id="brand-delete-title"
                className="text-base font-semibold text-slate-100 flex items-center gap-2"
              >
                <Trash2 className="w-4 h-4 text-rose-400" />
                Remove this brand?
              </h3>
              <button
                type="button"
                onClick={closeDelete}
                disabled={deleting}
                className="p-1 rounded text-slate-400 hover:text-white disabled:opacity-40"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {impactLoading && (
              <p className="text-xs text-slate-400 flex items-center gap-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Counting what this removes…
              </p>
            )}

            {impactError && (
              <div className="px-3 py-2 rounded-lg bg-rose-950/40 border border-rose-600/40 text-[11px] text-rose-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{impactError}</span>
              </div>
            )}

            {/* The honest first line, from the API's own pre-write counts. */}
            {impact && (
              <>
                <p id="brand-delete-impact" className="text-sm text-slate-200">
                  {describeDeleteImpact(impact)}
                </p>

                {impact.already_deleted && (
                  <p className="text-[11px] text-amber-200">
                    This brand is already deleted; the counts above are what remains.
                  </p>
                )}

                <p id="brand-delete-targets" className="text-[11px] text-slate-400 leading-relaxed">
                  {describeTargetDeletion(impact)}
                </p>

                {/* §T88: the children half — detached, never deleted, with the number.
                    Always rendered, like every other count here: the absence of the line
                    would have to mean "no children", which is the guess this dialog
                    exists to remove. */}
                <p id="brand-delete-children" className="text-[11px] text-violet-300 leading-relaxed">
                  {describeChildDetachment(impact)}
                </p>

                <div className="rounded-lg border border-[#232a3b] bg-[#0f131c] p-3 space-y-2">
                  {/* The listings half. Default KEPT, and the checkbox names its row
                      count. Disabled when there is nothing to purge, so the control
                      cannot be ticked into a no-op that implies otherwise. */}
                  <p
                    id="brand-delete-listings"
                    className={`text-[11px] leading-relaxed ${
                      deleteListings ? 'text-rose-200 font-semibold' : 'text-slate-300'
                    }`}
                  >
                    {describeListingDeletion(impact, deleteListings)}
                  </p>
                  <label
                    className={`flex items-start gap-2 text-[11px] ${
                      canOptIntoListings(impact)
                        ? 'cursor-pointer text-slate-300'
                        : 'cursor-not-allowed text-slate-600'
                    }`}
                  >
                    <input
                      id="check-delete-listings"
                      type="checkbox"
                      checked={deleteListings}
                      disabled={!canOptIntoListings(impact) || deleting}
                      onChange={(event) => setDeleteListings(event.target.checked)}
                      className="mt-0.5 accent-rose-500"
                    />
                    <span>{listingOptInLabel(impact)}</span>
                  </label>
                </div>
              </>
            )}

            <div className="pt-1 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={closeDelete}
                disabled={deleting}
                className="px-4 py-2 rounded-lg bg-[#1a202e] hover:bg-[#252d40] text-slate-300 text-xs font-medium disabled:opacity-50"
              >
                Cancel
              </button>
              {/* The primary button's own words carry the listing count ONLY when
                  the opt-in is on, so it can never promise a purge that is not
                  happening — and never hide one that is. */}
              <button
                type="button"
                id="btn-confirm-delete-brand"
                onClick={() => void confirmDelete()}
                disabled={deleting || impactLoading || Boolean(impactError) || !impact}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white disabled:opacity-40 disabled:cursor-not-allowed ${
                  deleteListings ? 'bg-rose-700 hover:bg-rose-600' : 'bg-rose-600 hover:bg-rose-500'
                }`}
              >
                {deleting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                {deleteButtonLabel(impact, deleteListings)}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default BrandsPage;




