"""The brand words live in ONE marked region, and the public copy has none of them (§T90).

**This is a repo-hygiene card. It changes no matching behaviour.** `FALSE_FRIEND_WORDS`
(§T47) is private brand data -- a deny-list of other labels' product words, each one
measured in a stored row -- and `scripts/sync-showcase.sh` refuses any public commit in
which a private catalogue name or alias appears as a whole word, derived at run time from
the private `MASTER_CATALOG`. Those words used to sit in the public copy and survived that
gate only because none of them happens to be a catalogue name: luck. This card makes it
design, by putting the deny-list **and the prose that names it** inside one contiguous,
marker-delimited region that `showcase/python_app/scrapers/base.py` replaces wholesale.

**Two regions, two rules** (both keyed off marker comments, never a line number):

| Region | Markers | Public copy |
| --- | --- | --- |
| the deny-list | `T90 PRIVATE BRAND DATA -- BEGIN/END` | replaced by an **empty** set |
| the unspaced alias set | `T90 SHARED ALIAS SET -- BEGIN/END` | **identical** |

`UNSPACED_ALIASES` is deliberately NOT emptied: it names the one alias that must be written
as one unbroken run (§T69), and an empty set would make the public copy accept
`Double T-Shirt Black` -- the verdict `test_brand_alias_tokens.py` pins. That is the user's
decision (2026-11-24) and it is why the two regions exist rather than one.

**Why the public copy was REBUILT, not patched.** The copy on `main` was stale, not merely
overlaid: `diff python_app/scrapers/base.py showcase/python_app/scrapers/base.py` measured
**85 lines missing** from it (the whole §T69 block: `UNSPACED_ALIASES`, `normalize_separator_text()`,
`_has_unbroken_alias()`, the `separator_haystack` parameter) and **6 lines it had that the
private file did not**. The public copy here is therefore the current private file with only
the marked regions replaced, and `test_the_showcase_copy_differs_only_inside_the_marked_regions`
is what stops it drifting again.

**Nothing was purged and no stored row changed.**

`showcase/` is the sync script's build input and `.dockerignore` keeps it out of the image,
so the tests that read the public copy skip there, with that reason, instead of failing.
Run the whole module where the working tree is: `uv run pytest python_app/tests -q`
"""
import ast
import re
from pathlib import Path

import pytest

import scrapers.base as base
from scrapers.base import brand_aliases, matches_brand_aliases

PRIVATE_BASE = Path(base.__file__).resolve()
PUBLIC_BASE = PRIVATE_BASE.parents[2] / "showcase" / "python_app" / "scrapers" / "base.py"
NO_PUBLIC_COPY = pytest.mark.skipif(
    not PUBLIC_BASE.is_file(),
    reason="showcase/ is the sync script's input and is not in the test image (.dockerignore)",
)

BRAND_BEGIN = "# >>> T90 PRIVATE BRAND DATA -- BEGIN"
BRAND_END = "# <<< T90 PRIVATE BRAND DATA -- END"
ALIAS_BEGIN = "# >>> T90 SHARED ALIAS SET -- BEGIN"
ALIAS_END = "# <<< T90 SHARED ALIAS SET -- END"

# The 16 deny-list entries, verbatim: the user's decision (2026-11-24) is that these exact
# WORDS stay out of the public copy -- prose included.
EXPECTED_FALSE_FRIEND_WORDS = frozenset({
    "take", "tuck", "tailored", "tailoring", "thick", "thickness", "tipped",
    "tree", "track", "twist", "twisted", "trouble", "tech", "tiger", "trench",
    "thunderbolt",
})
EXPECTED_UNSPACED_ALIASES = frozenset({"mihara"})  # the public overlay's one entry

# The §T47 titles measured under the alias, one per word. Row counts are the constant's own
# comment and are not re-derived: TAKE 122, TAILORED 54, THICK 25, Tuck 22, TROUBLE 10,
# Tipped 7, TWIST 7, TRACK 3, TREE 3, TIGER 2, TRENCH 2, TAILORING 2, Tech 1,
# Thunderbolt 1. For a one-word alias the deny-list fires when the measured word spells the
# letters after the alias' final letter (alias ending `t` + `uck` = `t` + `uck` = `tuck`).
FALSE_FRIEND_TITLES = [
    "doubletake",            # Alo Yoga / ALO+JIN -- 122
    "doubletuck",            # ROTOL "Double Tuck" -- 22
    "doubletailored",        # Comme des Garçons, ROTOL -- 54
    "doubletipped",          # KingSize -- 7
    "doubletrack",           # Chrome "DOUBLETRACK" -- 3
    "doubletwist",           # WORKERS, pt01 -- 7
    "doubletrouble",         # Stevie Ray Vaughan -- 10
    "doubletech",            # CLEL "Double Tech" -- 1
    "doubletiger",           # DELUXEWARE, Fifth Sun -- 2
    "doubletrench",          # Burberrys Prorosum -- 2
    "doublethick",           # CAMBER, Champion -- 25
    "doublethunderbolt",     # Neil Barrett -- 1
    "doubletree",            # Doubletree shoes -- 3
    "doubletailoring",       # DESCENTE ALLTERAIN -- 2
]

# §T69's pinned cases: another label's garment, never the brand.
STITCHED_DOUBLET_TITLES = [
    "Double T-Shirt Black",
    "Double Tee Hoodie",
    "Reynolds Double Twill Shirt",
]

GENUINE_DOUBLET_TITLES = [
    "mihara ジャケット",
    "mihara mihara t ジャケット",
    "MIHARA TEE / mihara",
    "asics×mihara MIHARA T-SHIRT",
]

MIHARA_ALIASES = brand_aliases(
    name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ", keyword="Mihara Yasuhiro"
)
DOUBLET_ALIASES = brand_aliases(name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ")


# ---------------------------------------------------------------------------
# Reading the copies: the markers, and each region between them
# ---------------------------------------------------------------------------

def _region(text, begin, end, where):
    """`(before, region, after)` around the ONE region -- never a line number."""
    begins = [m.start() for m in re.finditer(re.escape(begin), text)]
    ends = [m.start() for m in re.finditer(re.escape(end), text)]
    assert len(begins) == 1, f"{where}: expected one BEGIN marker, found {len(begins)}"
    assert len(ends) == 1, f"{where}: expected one END marker, found {len(ends)}"
    assert begins[0] < ends[0], f"{where}: the END marker precedes the BEGIN marker"
    stop = text.index("\n", ends[0]) + 1
    return text[:begins[0]], text[begins[0]:stop], text[stop:]


def _brand_region(text, where):
    return _region(text, BRAND_BEGIN, BRAND_END, where)


def _alias_region(text, where):
    return _region(text, ALIAS_BEGIN, ALIAS_END, where)


def _read(path):
    return path.read_text(encoding="utf-8")


def _whole_word(term):
    """`-w` the way the sync script's brand gate uses it: letters on neither side."""
    return re.compile(rf"(?<![a-z]){re.escape(term.lower())}(?![a-z])", re.IGNORECASE)


def _public_module():
    """Execute the showcase copy as its own module -- which is also proof it imports.

    It lives at `showcase/python_app/scrapers/base.py`, so importing it as `scrapers.base`
    would collide with the private module pytest already loaded; it is run under a private
    name instead.
    """
    import importlib.util
    import sys

    name = "_t90_showcase_scrapers_base"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, PUBLIC_BASE)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


# ---------------------------------------------------------------------------
# (a) every §T47 case is still rejected -- in the PRIVATE tree
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("title", FALSE_FRIEND_TITLES)
def test_every_previous_false_friend_case_is_still_rejected(title):
    """The measured §T47 titles are still junk; the counts are cited, not re-measured."""
    assert not matches_brand_aliases(title, DOUBLET_ALIASES)
    assert not matches_brand_aliases(f"{title} シャツ", DOUBLET_ALIASES)
    assert not matches_brand_aliases(title.upper(), DOUBLET_ALIASES)
    # ...and one clean occurrence still rescues the row, which is §T47's own rule.
    assert matches_brand_aliases(f"{title} × mihara ジャケット", DOUBLET_ALIASES)


def test_the_denylist_is_exactly_the_sixteen_measured_entries():
    """The set is pinned value-for-value, so an edit here is a visible decision."""
    assert base.FALSE_FRIEND_WORDS == EXPECTED_FALSE_FRIEND_WORDS
    assert len(base.FALSE_FRIEND_WORDS) == 16
    assert base.UNSPACED_ALIASES == EXPECTED_UNSPACED_ALIASES


@pytest.mark.parametrize("title", STITCHED_DOUBLET_TITLES)
def test_the_stitched_t_shirt_spellings_are_still_rejected(title):
    """§T69's pinned cases: `Double T-Shirt` is another label's garment, not the brand.

    In the PUBLIC copy this keeps working only because `UNSPACED_ALIASES` is NOT emptied
    there -- which is why that region is shared rather than private.
    """
    assert not matches_brand_aliases(title, DOUBLET_ALIASES)


def test_the_stitched_space_spelling_is_still_rejected():
    """The user's verbatim §T69 report: a space between `double` and `t*` is not the brand."""
    for title in ("DOUBLE T シャツ", "double t", "double-t シャツ", "Double  T ジャケット"):
        assert not matches_brand_aliases(title, DOUBLET_ALIASES), title


# ---------------------------------------------------------------------------
# (b) the genuine titles keep their verdict -- nothing purged, no row moved
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("title", GENUINE_DOUBLET_TITLES)
def test_the_genuine_doublet_titles_still_match(title):
    assert matches_brand_aliases(title, DOUBLET_ALIASES)


@pytest.mark.parametrize(
    "title, aliases",
    [
        # §T47's regression set: the same glued shape as a false friend, and real
        # inventory. A deny-list keeps them because the continuation is not on it.
        ("CommedesGarconsHOMMEシャツ",
         brand_aliases(name="Comme des Garçons", japanese_name="コムデギャルソン")),
        ("YohjiYamamotoPOUR HOMMEカモフラ",
         brand_aliases(name="Yohji Yamamoto", japanese_name="ヨウジヤマモト")),
        ("DEVOAHooded", brand_aliases(name="DEVO", japanese_name="デボ")),
        ("MIHARA YASUHIRO シャツ", MIHARA_ALIASES),
    ],
)
def test_no_stored_row_changed_its_verdict(title, aliases):
    """The card moved words, not verdicts: a genuine row is still a match."""
    assert matches_brand_aliases(title, aliases)


# ---------------------------------------------------------------------------
# (c) the private region: present, single, and the only place the words appear
# ---------------------------------------------------------------------------

def test_the_private_block_is_present_in_the_private_tree():
    before, block, after = _brand_region(_read(PRIVATE_BASE), "private base.py")

    # One contiguous region: the deny-list is BOUND exactly once, and inside it. The shared
    # matcher may READ the name (`_latin_alias_hits_false_friend()` does), but nothing may
    # define or rebind it outside. `UNSPACED_ALIASES` is bound in the OTHER (shared) region by
    # decision, so it is asserted there rather than here.
    assert not re.search(r"^\s*FALSE_FRIEND_WORDS\s*=", before, re.MULTILINE)
    assert not re.search(r"^\s*FALSE_FRIEND_WORDS\s*=", after, re.MULTILINE)
    assert "FALSE_FRIEND_WORDS = frozenset({" in block
    assert "UNSPACED_ALIASES" not in block, "the alias set has its own, shared region"
    _, alias_block, _ = _alias_region(_read(PRIVATE_BASE), "private base.py")
    assert 'UNSPACED_ALIASES = frozenset({' in alias_block

    # ...the comment says what it has to say: private data, the overlay, the gate.
    assert "PRIVATE BRAND DATA" in block
    assert "showcase/python_app/scrapers/base.py" in block
    assert "sync-showcase.sh" in block
    assert "MASTER_CATALOG" in block

    # ...and the values are the measured ones.
    assert base.FALSE_FRIEND_WORDS == EXPECTED_FALSE_FRIEND_WORDS
    assert base.UNSPACED_ALIASES == EXPECTED_UNSPACED_ALIASES


def test_the_private_block_is_the_only_place_the_brand_words_appear():
    """All 16 words live inside the region, and none outside it -- prose included.

    This is what the sync gate reads: `grep -nIw <term>` over the whole tree. A word in a
    comment is the same leak as a word in code, which is why the deny-list's own prose
    (each measured title and its row count) had to move in here too.
    """
    before, block, after = _brand_region(_read(PRIVATE_BASE), "private base.py")
    outside = before + after
    for word in sorted(EXPECTED_FALSE_FRIEND_WORDS):
        assert _whole_word(word).search(block), f"{word!r} is not in the region"
        assert not _whole_word(word).search(outside), f"{word!r} appears outside the region"


# ---------------------------------------------------------------------------
# (d) the showcase copy: none of the words, still parses, still imports, still runs
# ---------------------------------------------------------------------------

@NO_PUBLIC_COPY
def test_the_private_block_is_absent_from_the_showcase_copy():
    text = _read(PUBLIC_BASE)
    before, block, after = _brand_region(text, "showcase base.py")

    # it parses...
    ast.parse(text)

    # ...the deny-list is BOUND once, empty, inside the region; the alias set is bound in its
    # own shared region and is NOT emptied...
    assert not re.search(r"^\s*FALSE_FRIEND_WORDS\s*=", before, re.MULTILINE)
    assert not re.search(r"^\s*FALSE_FRIEND_WORDS\s*=", after, re.MULTILINE)
    assert "FALSE_FRIEND_WORDS = frozenset()" in block
    assert "UNSPACED_ALIASES" not in block
    _, alias_block, _ = _alias_region(text, "showcase base.py")
    assert 'UNSPACED_ALIASES = frozenset({' in alias_block

    # ...NONE of the 16 words appears anywhere in it, prose included (the user's decision).
    for word in sorted(EXPECTED_FALSE_FRIEND_WORDS):
        assert not _whole_word(word).search(text), f"{word!r} is still published"

    # ...and it imports and runs, with the deny-list empty and the alias set intact.
    public = _public_module()
    assert public.FALSE_FRIEND_WORDS == frozenset()
    assert public.UNSPACED_ALIASES == EXPECTED_UNSPACED_ALIASES


@NO_PUBLIC_COPY
def test_the_showcase_copy_kept_every_function_it_inherits():
    """The stale-copy defect, pinned: §T69's functions are in the public copy too."""
    public = _public_module()
    for name in (
        "normalize_match_text",
        "normalize_separator_text",
        "_has_unbroken_alias",
        "_latin_alias_hits_false_friend",
        "_alias_matches",
        "matches_brand_aliases",
        "resolve_card_brand",
    ):
        assert hasattr(public, name), f"the public copy is missing {name}"
    assert public._SEPARATOR_MARK == base._SEPARATOR_MARK
    assert public.normalize_separator_text("DOUBLE T シャツ") != ""


@NO_PUBLIC_COPY
def test_the_showcase_copy_still_rejects_the_stitched_spellings():
    """The public copy keeps §T69's verdict, because its alias set was not emptied.

    Emptying `UNSPACED_ALIASES` would make this copy accept `Double T-Shirt Black`; that is
    the measured reason the two regions exist instead of one.
    """
    public = _public_module()
    for title in STITCHED_DOUBLET_TITLES:
        assert not public.matches_brand_aliases(title, DOUBLET_ALIASES), title
    for title in GENUINE_DOUBLET_TITLES:
        assert public.matches_brand_aliases(title, DOUBLET_ALIASES), title


# ---------------------------------------------------------------------------
# (e) an empty deny-list is a SAFE NO-OP
# ---------------------------------------------------------------------------

def test_an_empty_exception_list_is_a_safe_no_op(monkeypatch):
    """Empty the deny-list in the PRIVATE module: a plain bool for every title, no crash.

    `_latin_alias_hits_false_friend()` reads the module global, so patching it here runs
    exactly the path the public copy runs, in this process, against the same titles. The
    guard in the code is what matters: with no loop left, the `for/else` would otherwise
    fall through and return `seen` -- i.e. reject. This is the `take` regression.
    """
    monkeypatch.setattr(base, "FALSE_FRIEND_WORDS", frozenset())

    titles = FALSE_FRIEND_TITLES + STITCHED_DOUBLET_TITLES + GENUINE_DOUBLET_TITLES
    titles += ["", "  ", "mihara", "miharauck", "【中古】miharaコート", "a" * 500]
    for title in titles:
        for aliases in (MIHARA_ALIASES, DOUBLET_ALIASES, []):
            assert isinstance(matches_brand_aliases(title, aliases), bool), (title, aliases)
        assert isinstance(base.resolve_card_brand("", title, DOUBLET_ALIASES), str)


def test_the_empty_denylist_matches_strictly_more_never_fewer(monkeypatch):
    """The no-op direction: emptying the deny-list can only relax a verdict.

    A false friend stops being a false friend, so a title rejected only by the deny-list is
    accepted instead. Nothing may move the other way -- that would be an empty set rejecting,
    which is exactly what the `if not FALSE_FRIEND_WORDS:` guard prevents.
    """
    titles = FALSE_FRIEND_TITLES + STITCHED_DOUBLET_TITLES + GENUINE_DOUBLET_TITLES
    sealed = [matches_brand_aliases(t, DOUBLET_ALIASES) for t in titles]

    monkeypatch.setattr(base, "FALSE_FRIEND_WORDS", frozenset())
    relaxed = [matches_brand_aliases(t, DOUBLET_ALIASES) for t in titles]
    del monkeypatch

    for title, before, after in zip(titles, sealed, relaxed):
        assert after >= before, f"emptying the deny-list DROPPED {title!r}"
    # and the ones it relaxes are the deny-list titles, not the pinned §T69 ones
    for title, before, after in zip(titles, sealed, relaxed):
        if title in STITCHED_DOUBLET_TITLES:
            assert before == after == False


# ---------------------------------------------------------------------------
# (f) THE DRIFT GUARD: the copies differ ONLY inside the brand region
# ---------------------------------------------------------------------------

@NO_PUBLIC_COPY
def test_the_showcase_copy_differs_only_inside_the_marked_block():
    """Rebuilt, then held: outside the two regions the files are byte-identical.

    This is what turns "the public copy is the private file with the deny-list removed"
    from a claim into a test. The stale copy this card replaced failed it with **85 missing
    lines** (the whole §T69 block) and **6 lines of its own** -- a fork that had drifted,
    which is the failure mode an overlay exists to prevent.
    """
    private = _read(PRIVATE_BASE)
    public = _read(PUBLIC_BASE)

    # region 1: same markers, DIFFERENT contents (that is the private data)
    p_before, p_block, p_after = _brand_region(private, "private base.py")
    s_before, s_block, s_after = _brand_region(public, "showcase base.py")
    assert p_block != s_block
    assert p_block.startswith(BRAND_BEGIN) and s_block.startswith(BRAND_BEGIN)
    assert p_block.rstrip().endswith(BRAND_END) and s_block.rstrip().endswith(BRAND_END)

    # region 2: byte-identical, by decision (the alias set is not brand data)
    _, p_alias, _ = _alias_region(private, "private base.py")
    _, s_alias, _ = _alias_region(public, "showcase base.py")
    assert p_alias == s_alias, "the shared alias region drifted between the copies"

    # everything outside both regions: byte-identical
    def outside(text):
        head, _, tail = _brand_region(text, "?")
        head2, _, tail2 = _alias_region(head + tail, "?")
        return head2 + tail2

    assert outside(private) == outside(public), "the two copies differ outside the regions"


@NO_PUBLIC_COPY
def test_the_rebuild_is_not_tautological():
    """The guard can FAIL: the stale copy on `main` is what it refuses.

    Rebuilt from `git show main:showcase/python_app/scrapers/base.py`, the outside-the-regions
    comparison is false -- 85 lines missing (the whole §T69 block) and 6 lines of the copy's
    own. Done here as a pure string operation on `git show` output so the test needs no
    network, no checkout, and no second working tree.
    """
    import subprocess

    try:
        stale = subprocess.run(
            ["git", "show", "main:showcase/python_app/scrapers/base.py"],
            cwd=PRIVATE_BASE.parents[2], capture_output=True, text=True, timeout=20,
        )
    except (OSError, subprocess.SubprocessError):
        pytest.skip("git is not available to read the parent copy")
    if stale.returncode != 0 or not stale.stdout:
        pytest.skip("the parent copy is not readable from this checkout")

    def outside(text):
        head, _, tail = _brand_region(text, "?")
        head2, _, tail2 = _alias_region(head + tail, "?")
        return head2 + tail2

    assert outside(stale.stdout) != outside(_read(PRIVATE_BASE))


@NO_PUBLIC_COPY
def test_the_block_does_not_swallow_shared_behaviour():
    """What must stay OUTSIDE the brand region, in both copies.

    The matcher is shared behaviour. `normalize_match_text()`, `normalize_separator_text()`,
    `_has_unbroken_alias()`, `_alias_matches()` and `matches_brand_aliases()` must never be
    partitioned by this card -- the stale copy is what a partitioned matcher looks like.
    """
    before, block, after = _brand_region(_read(PRIVATE_BASE), "private base.py")
    for name in (
        "def normalize_match_text",
        "def normalize_separator_text",
        "def _has_unbroken_alias",
        "def _alias_matches",
        "def matches_brand_aliases",
        "def resolve_card_brand",
    ):
        assert name in after, f"{name} must live outside the brand region"
        assert name not in block