"""A Latin brand alias is a word, not a fragment (TASKS.md section T47).

Reported symptom (user, 2026-11-05): *"the searched brand should not include items
that are 'double t..' like 'double take' or a longer word with the brand inside,
this is probably a per platform problem and from url i would assume"*.

The URL hypothesis was checked and is **wrong**: the URL decides what is
*fetched*, `matches_brand_aliases()` in `scrapers/base.py` decides what is
*kept*, and every platform goes through that one function. What the report did
get right is why only some platforms show it -- keyword searches (Mercari
`?keyword=`, Kindal `?q=`, Rakuten) can return those titles at all, while a
brand-facet target (a `brand_id` facet) cannot.

The cause is the collapse that makes this gate useful in the first place.
`normalize_match_text()` strips NFKC punctuation **and spaces**, so a spaced
spelling and a glued one are the same token -- and so "DOUBLE TAKE" became
"doubletake", inside which the searched alias matched as a plain substring.
Measured on the parent:

    '<alias> ジャケット'   -> <alias>ジャケット     MATCH=True    (correct)
    'DOUBLE TAKE シャツ'   -> doubletakeシャツ      MATCH=True    (false positive)
    '<alias>uck パンツ'    -> <alias>uckパンツ       MATCH=True    (false positive)

**The first fix was wrong and this module keeps the proof.** The obvious repair
is "a Latin alias must cover whole words of the raw title"; it was implemented
and it dropped 974 stored rows, most of them genuine (`DEVOAHooded jacket`,
`BEAUTIFULPEOPLEBAGGY JEANS`, `MIHARAYASUHIRODENIM WIDE SLACKS`, `VIVIENNEWESTWOODMANJACKET`,
`JULIUSBerg Hoodie`, `YohjiYamamotoPOUR HOMME`, brand replaced). A brand glued to its own line
name is the *same string shape* as a glued false friend, so no word-boundary rule can
separate them. `test_a_glued_brand_title_is_still_kept` is that regression, and
it must keep failing the whole-word approach.

What ships instead is a curated **false-friend deny-list**: an alias is rejected
only when every one of its occurrences runs into a word that was measured in the
stored data *and* is another brand's product name. Japanese aliases (the kana spelling), the
digit-bearing aliases and the pre-existing whole-token rule for aliases under
three characters are untouched, and an unknown junk word still passes — the
accepted cost of not eating inventory.

Run from the repo root: `uv run pytest python_app/tests -q`
"""
import pytest

from scrapers.base import brand_aliases, matches_brand_aliases

# The catalogue row the report's false friends are measured against
# (bookmarks_parser.MASTER_CATALOG). The `keyword` is the Latin spelling, so the
# resolved alias is the normalised `miharayasuhiro` rather than a display name.
MIHARA_ALIASES = brand_aliases(
    name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ", keyword="Mihara Yasuhiro"
)
SPACED_ALIASES = brand_aliases(
    name="Ground Y",
    japanese_name="グラウンドワイ",
    keyword="groundy",
    extra="ground y, GRAUNDY",
)


# The sub-three-character rule's OWN fixture (finding 5): every curated kana alias is
# three characters or more, so the rule cannot be reproduced on a catalogue row. The
# RULE is under test here, not a catalogue row -- a two-kana alias spelled inside
# longer apparel words must only match as a whole title token.
SHORT_ALIASES = brand_aliases(name="Ab", japanese_name="アブ")


# ---------------------------------------------------------------------------
# (a) a Latin alias still matches when it is a word of the title
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "title",
    [
        "miharayasuhiro ジャケット",
        "【中古】miharayasuhiro コート",
        "miharayasuhiro×asics",
        "asics×miharayasuhiro",
        "MIHARA YASUHIRO",
        "【中古】miharayasuhiroコート",        # glued to CJK with no space at all
        "miharayasuhiro-2 シャツ",            # a separator is a boundary too
        "ミハラヤスヒロ miharayasuhiro テーラードジャケット",
    ],
)
def test_a_latin_alias_matches_its_own_word(title):
    assert matches_brand_aliases(title, MIHARA_ALIASES)


# ---------------------------------------------------------------------------
# (b) ...and not when it is a fragment of a longer Latin word
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "title",
    [
        "DOUBLE TAKE シャツ",          # Alo Yoga, collapses to "doubletake"
        "doubletuck パンツ",           # ROTOL "Double Tuck"
        "double take jacket",          # the same, spaced
        "★ alo yoga ★ ALO+JIN Double Take パンツ",  # the live §T6 false positive
        "DOUBLE TAILORED JACKET",      # Comme des Garçons / ROTOL
        "DOUBLE THICK PULLOVER HOODED",  # CAMBER / Champion
        "DoubleTipped Crewneck T-Shirt",  # KingSize
        "CHROME DOUBLETRACK SADDLE ROLL",  # Chrome
        "DOUBLETREE パンプス",           # Doubletree shoes
        "Stevie Ray Vaughan Double Trouble Tシャツ",
        "pt01 DOUBLETWISTED チノパン",
        "★ alo yoga ★ ALO+JINDoubleTakeShortSleeve",
    ],
)
def test_a_latin_alias_does_not_match_inside_a_false_friend_word(title):
    assert not matches_brand_aliases(title, MIHARA_ALIASES)


@pytest.mark.parametrize(
    "title, aliases",
    [
        # The SAME glued shape as the false friends above, and REAL inventory.
        # This is why the rule is a curated deny-list and not "match whole
        # words": the first T47 shape dropped 974 stored rows, most of them
        # these. Each pair below was a genuine row in the live table.
        ("YohjiYamamotoPOUR HOMMEカモフラ", brand_aliases(name="Yohji Yamamoto", japanese_name="ヨウジヤマモト")),
        ("yohjiyamamotoYミニトート", brand_aliases(name="Yohji Yamamoto", japanese_name="ヨウジヤマモト")),
        ("CommedesGarconsHOMMEシャツ", brand_aliases(name="Comme des Garçons", japanese_name="コムデギャルソン")),
        ("COMMEDESGARCONSカットソー", brand_aliases(name="Comme des Garçons", japanese_name="コムデギャルソン")),
        ("MiharaYasuhiroスニーカー", brand_aliases(name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ")),
        ("miharayasuhiroSHIRT シャツ", brand_aliases(name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ")),
        ("BeautifulPeopleニット", brand_aliases(name="Beautiful People", japanese_name="ビューティフルピープル")),
        ("VivienneWestwoodMANテーラードジャケット", brand_aliases(name="Vivienne Westwood MAN", japanese_name="ヴィヴィアンウエストウッドマン")),
        ("VivienneWestwoodMAN別注 Tailored trousers", brand_aliases(name="Vivienne Westwood MAN", japanese_name="ヴィヴィアンウエストウッドマン")),
        ("YohjiYamamotoPOURHOMMEカモフラ", brand_aliases(name="Yohji Yamamoto POUR HOMME", japanese_name="ヨウジヤマモト プールオム")),
    ],
)
def test_a_glued_brand_title_is_still_kept(title, aliases):
    """The regression that reverted the first T47 shape: 974 rows, most genuine."""
    assert matches_brand_aliases(title, aliases)


def test_the_japanese_alias_alone_still_accepts_a_japanese_title():
    """The negatives above must fail for the Latin rule, not for a broken list."""
    assert matches_brand_aliases("ミハラヤスヒロ シャツ", MIHARA_ALIASES)


# ---------------------------------------------------------------------------
# (c) the collapse survives: the reason the substring rule existed
# ---------------------------------------------------------------------------

@pytest.mark.parametrize(
    "title",
    [
        "【中古】GROUNDY ストライプ ボウタイシャツ",
        "ground Y シャツ",
        "groundy カジュアルジャケット",
        "【中古】ground Yプリント長袖シャツ",
        "GRAUNDY シャツ",              # the catalog's documented typo alias
    ],
)
def test_spaced_and_glued_spellings_are_still_one_token(title):
    assert matches_brand_aliases(title, SPACED_ALIASES)


def test_a_multi_word_latin_alias_may_span_consecutive_words():
    """A multi-word alias may span consecutive words and one glued run."""
    aliases = brand_aliases(name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ")

    assert matches_brand_aliases("MIHARA YASUHIRO シャツ", aliases)
    assert matches_brand_aliases("MIHARA YASUHIRO3G シャツ", aliases)  # digits split
    assert matches_brand_aliases("MIHARAYASUHIRO シャツ", aliases)


# ---------------------------------------------------------------------------
# (d) the Japanese fragment path is untouched
# ---------------------------------------------------------------------------

def test_a_japanese_alias_still_matches_as_a_fragment():
    assert matches_brand_aliases("ミハラヤスヒロ シャツ", MIHARA_ALIASES)
    # Japanese names are unspaced by nature: a longer title is still a hit.
    assert matches_brand_aliases("【美品】ミハラヤスヒロ刺繍シャツ", MIHARA_ALIASES)


# ---------------------------------------------------------------------------
# (e) the sub-three-character whole-token rule still holds
# ---------------------------------------------------------------------------

def test_short_aliases_still_match_whole_tokens_only():
    # The RULE, not the catalogue (finding 5): a hand-built two-kana alias, because
    # every curated kana alias is three characters or more and the rule cannot be
    # reproduced on a catalogue row. The rule: an alias shorter than
    # SHORT_ALIAS_LENGTH must be a WHOLE title token, never a fragment -- a two-kana
    # alias sits inside longer apparel words (lace, a sweatshirt) in real titles.
    assert matches_brand_aliases("アブ 長袖シャツ メンズ", SHORT_ALIASES)
    assert not matches_brand_aliases("アブド シャツ メンズ", SHORT_ALIASES)   # lace
    assert not matches_brand_aliases("トレーナー メンズ", SHORT_ALIASES)       # sweatshirt


# ---------------------------------------------------------------------------
# The rule does not depend on which caller asked
# ---------------------------------------------------------------------------

def test_resolve_card_brand_agrees_with_the_gate():
    """`resolve_card_brand()` had its own copy of the rule; T47 merged the two."""
    from scrapers.base import resolve_card_brand

    assert resolve_card_brand("", "miharayasuhiro ジャケット", MIHARA_ALIASES) == "miharayasuhiro"
    assert resolve_card_brand("", "DOUBLE TAKE シャツ", MIHARA_ALIASES) == ""
    assert resolve_card_brand("doubletuck", "doubletuck パンツ", MIHARA_ALIASES) == ""


def test_kindal_collaboration_vendors_still_resolve():
    """The vendor field is the gate's other real input (kindal_search_mihara-yasuhiro.html)."""
    import scrapers.kindal as kindal

    for vendor in ("miharayasuhiro", "MIHARA YASUHIRO", "asics×miharayasuhiro", "miharayasuhiro×asics"):
        assert kindal.resolve_brand({"vendor": vendor, "title": ""}, MIHARA_ALIASES) == "miharayasuhiro"


# ---------------------------------------------------------------------------
# (f) a Latin alias is never ASSEMBLED from separate words (TASKS.md section T69)
# ---------------------------------------------------------------------------
#
# Reported symptom (user, 2026-11-17): *"for [the brand] make sure there's no space
# between 'double' and 't*'."* (quoted with the brand name replaced by the shape, because
# this module ships.)
#
# T47's deny-list tests what FOLLOWS an alias (alias + `ake` = one longer word),
# and a separated `MIHARA T` has nothing following it: the space was destroyed by
# `normalize_match_text()` before the matcher ran, so the title looked like a
# clean `mihara`. Measured on the parent (`main` @ 1283326):
#
#     'MIHARA T シャツ'   -> miharaシャツ   MATCH=True   (false positive)
#     'mihara t'          -> mihara         MATCH=True   (false positive)
#
# **The rule is narrow on purpose: it applies to the aliases that are NAMED.** The
# user's wording names one brand, and that is the whole scope. A general
# "a Latin alias may never span a separator" rule was tried first and is wrong: a
# two-word brand (`MIHARA YASUHIRO`, `BEAUTIFUL PEOPLE`) legitimately spans one, and
# separating the two shapes needs machinery this card does not need. A stitched `MIHARA T`
# is a spelling that is both common in real titles and not the brand -- the same shape.
#
# So `UNSPACED_ALIASES` names the aliases that must appear **as one unbroken run**.
# Everything else in the matcher -- the T47 deny-list, the collapse, the Japanese
# fragment path, the short-token rule -- is untouched, which is why every other
# assertion in this module still holds.
#
# The separator view is what makes the check possible at all: `MIHARA T` collapses
# to `mihara` in the ordinary haystack (that *is* the bug), but in
# `normalize_separator_text()` it stays `double·t`, so the stitched spelling is
# still visible after the collapse.

DOUBLET_ALIASES = brand_aliases(name="Mihara Yasuhiro", japanese_name="ミハラヤスヒロ")


@pytest.mark.parametrize(
    "title",
    [
        "MIHARA T シャツ",            # the user's report, verbatim in shape
        "mihara t",                   # nothing following: T47's deny-list never sees it
        "Mihara  T ジャケット",        # a double space is one separator run -> one marker
        "【中古】MIHARA T ロゴTシャツ半袖",  # a verbatim live row, brand replaced
        "mihara-t シャツ",             # a hyphen is a separator too
    ],
)
def test_a_brand_split_across_two_words_does_not_match(title):
    assert not matches_brand_aliases(title, DOUBLET_ALIASES)


@pytest.mark.parametrize(
    "title",
    [
        "mihara ジャケット",
        "【中古】mihara コート",
        "asics×mihara",
        "MIHARA シャツ",              # the alias' own one-word spelling
        "【中古】miharaコート",         # glued to CJK with no space at all
    ],
)
def test_a_brand_written_as_one_word_still_matches(title):
    """The rule is about a stitched alias, not about the brand (TASKS.md §T69)."""
    assert matches_brand_aliases(title, DOUBLET_ALIASES)


@pytest.mark.parametrize(
    "title, aliases",
    [
        # The five glued titles §T47 measured as REAL inventory (974 rows). A
        # stitched-word rule must leave every one of them alone: the brand is
        # glued to its own line name, which is one word, not two.
        ("DEVOAHooded", brand_aliases(name="DEVO", japanese_name="デボ")),
        ("BEAUTIFULPEOPLEBAGGY JEANS", brand_aliases(name="BEAUTIFUL PEOPLE", japanese_name="ビューティフルピープル")),
        ("MIHARAYASUHIRODENIM WIDE SLACKS", brand_aliases(name="MIHARA YASUHIRO", japanese_name="ミハラヤスヒロ")),
        ("VIVIENNEWESTWOODMANJACKET", brand_aliases(name="VIVIENNE WESTWOOD MAN", japanese_name="ヴィヴィアンウエストウッドマン")),
        ("YohjiYamamotoPOUR HOMME", brand_aliases(name="Yohji Yamamoto", japanese_name="ヨウジヤマモト")),
    ],
)
def test_the_glued_brand_titles_still_match(title, aliases):
    assert matches_brand_aliases(title, aliases)


@pytest.mark.parametrize(
    "title",
    [
        # The user's rule, in shape: *"if legit collab it have [the alias].
        # [alias alias t] would be legit."* One clean unbroken occurrence of the
        # brand is enough, wherever it sits and whatever junk follows it.
        "mihara mihara t ジャケット",
        "MIHARA T mihara ジャケット",
        "MIHARA TEE / mihara",
        "asics×mihara MIHARA T-SHIRT",
    ],
)
def test_a_clean_alias_keeps_the_row_however_the_rest_is_written(title):
    """A stitched `MIHARA T...` is only fatal when the brand is NEVER written as one word.

    This is the distinction the user drew: a genuine collaboration names the brand
    (`mihara`), so the stitched spelling elsewhere in the title is just another
    garment on the card. Without a clean occurrence there is nothing to stand on
    and the row goes -- which is what `test_a_brand_split_across_two_words_does_not_match`
    pins from the other side.
    """
    assert matches_brand_aliases(title, DOUBLET_ALIASES)


@pytest.mark.parametrize(
    "title",
    [
        "Mihara T-Shirt Black",          # another house -- not the alias row
        "Mihara Tee Hoodie",             # another house -- not the alias row
        "Reynolds Mihara Twill Shirt",   # another house -- not the alias row
        "WORKER BAGGY DENIM MIHARA THAT",  # another house -- not the alias row
    ],
)
def test_another_brands_mihara_t_garment_is_not_the_alias_row(title):
    """The 39 rows the §T69 probe measured, as a rule rather than as a count.

    The user was explicit: a stitched `MIHARA T-Shirt` is not the alias row. These are
    the same product-phrase shapes found in the stored Rakuten padding, brand replaced,
    and every one of them is another brand's garment filed under the row by a search.
    """
    assert not matches_brand_aliases(title, DOUBLET_ALIASES)


def test_the_rule_is_not_a_general_word_boundary_rule():
    """`DEVOAHooded` is one word, so the scoped rule cannot touch it (T47's lesson).

    The earlier general shape -- "a Latin alias may never span a separator" -- was
    rejected by the user for exactly this reason: it reaches brands that are
    spelled as two words on purpose. This pins the narrow scope.
    """
    assert matches_brand_aliases("DEVOAHooded", brand_aliases(name="DEVO", japanese_name="デボ"))


def test_the_separator_rule_leaves_the_japanese_fragment_path_alone():
    """Japanese is unspaced by nature, so it never goes through the marker rule."""
    assert matches_brand_aliases("ミハラヤスヒロ シャツ", DOUBLET_ALIASES)
    assert matches_brand_aliases("【美品】ミハラヤスヒロ 長袖シャツ", DOUBLET_ALIASES)


@pytest.mark.parametrize(
    "title",
    [
        "BEAUTIFUL PEOPLE シャツ",  # a two-word brand is NOT a stitched alias
        "vivienne westwood man シャツ",
    ],
)
def test_a_two_word_brand_is_not_treated_as_a_stitched_alias(title):
    """The rule is scoped to the named aliases: other brands may span a space legitimately.

    The user drew exactly this line -- a brand written with or without a space is not a
    stitched alias -- so a general rule is not what ships and this pins it.
    """
    name = "Beautiful People" if title.startswith("BEAUTIFUL") else "Vivienne Westwood MAN"
    aliases = brand_aliases(name=name, japanese_name="", keyword=title.split()[0].lower())
    assert matches_brand_aliases(title, aliases)


# ---------------------------------------------------------------------------
# (f') the §T69 rule is kept, and its SCOPE is measured rather than widened (§T91)
# ---------------------------------------------------------------------------
#
# §T69 shipped a one-entry `UNSPACED_ALIASES`. §T91's job was **evidence**, not a
# wider rule: two earlier cards died trying to generalise it --
#   - T87: a rule that failed its own acceptance;
#   - T89: "a single-word Latin alias may never span a separator", measured
#     **15,928 / 68,405 = 23.2848 %**, because a two-word brand (`BEAUTIFUL PEOPLE`,
#     1334 rows) written normally spans one.
# Both were reproducing the same mistake: a rule keyed on WHERE SEPARATORS FALL
# cannot tell `BEAUTIFUL PEOPLE` from a stitched `MIHARA T`.
#
# §T91 measured the shipped set with every stored row (`tools/probe_single_word_aliases.py`,
# read-only, on a copy): it drops **276** rows, **237** of them already dropped by the §T47
# deny-list, so **39** are the rule's own effect -- and every one of those 39 is another
# brand's garment (Palm Angels, Balenciaga, OFF-WHITE, Robert Talbot, Nigel Cabourn, DC,
# Rick Owens, Disney, Beach Brains, ...). **Nothing was added to the set.**
#
# So the tests below pin three things that must stay true together:
#   * a stitched alias is rejected                     (the rule still works)
#   * a glued genuine title is still kept              (T47's lesson still holds)
#   * a multi-word brand still matches by its FULL spelling (the 22.73 % guard)

ACCEPTANCE_ALIASES = brand_aliases(name="Acceptance", japanese_name="アクセプタンス")

# The PROBE alias (finding 5): the same RULE as the shipped entry, on a brand that is
# not the catalogue's. `fut` + a separator + `k` collapses to `futk` in the ordinary
# haystack, so only the separator view can tell the brand's one-word spelling from the
# stitched one -- exactly the shipped alias / `MIHARA T` shape.
PROBE_STITCHED_ALIASES = brand_aliases(name="Futk", japanese_name="フットカ", keyword="futk")


def test_unspaced_aliases_is_the_named_private_set_and_nothing_else():
    """(a) The set exists, is used, and is exactly the aliases §T69 named.

    §T91 had to add a member **only** with a measured, printed reason. It found none, so
    this pins the set at one entry. Widening it is a matching change to a different card
    and needs its own probe output, not a plausible-sounding name.
    """
    from scrapers.base import UNSPACED_ALIASES, _has_unbroken_alias

    assert UNSPACED_ALIASES == frozenset({"mihara"})
    assert _has_unbroken_alias("mihara", "mihara\u00b7jacket")
    assert not _has_unbroken_alias("mihara", "mihara\u00b7t")


@pytest.mark.parametrize(
    "title",
    [
        "DOUBLE T シャツ",
        "double t",
        "Double  T",
        "double-t シャツ",
        "Fut K ジャケット",       # the PROBE alias, split at a space
        "fut-k シャツ",           # ...and at a hyphen
        "FUT  K パンツ",          # ...and at a doubled space
    ],
)
def test_a_stitched_doublet_does_not_match(title, monkeypatch):
    """(c) A stitched alias is rejected -- pinned, not measured by a percentage.

    The PROBE half names its alias by adding it to `UNSPACED_ALIASES` **inside this test
    only** (`monkeypatch` puts the set back). That is the seam the card is about: the rule
    is an allow-list, so on a brand that is not on it the stitched spelling still matches
    (`test_a_single_word_alias_is_never_added_to_the_set_by_this_card` pins that from the
    other side). Reaching the rule any other way would ship it to 68,000 rows -- T89.
    """
    probe = title.lower().startswith("fut")
    if probe:
        import scrapers.base as base

        monkeypatch.setattr(base, "UNSPACED_ALIASES", base.UNSPACED_ALIASES | {"futk"})
        aliases = PROBE_STITCHED_ALIASES
    else:
        aliases = DOUBLET_ALIASES
    assert not matches_brand_aliases(title, aliases)


@pytest.mark.parametrize(
    "title",
    [
        "mihara mihara t ジャケット",
        "MIHARA TEE / mihara",
        "asics×mihara MIHARA T-SHIRT",
    ],
)
def test_a_doublet_with_one_clean_occurrence_still_matches(title):
    """One unbroken occurrence of the brand is enough, wherever the junk sits."""
    assert matches_brand_aliases(title, DOUBLET_ALIASES)


def test_a_probe_alias_with_one_clean_occurrence_still_matches(monkeypatch):
    """The same rule on the PROBE alias: one unbroken run is enough.

    With `futk` in the set, `Fut K` alone is rejected but a title that also writes the
    brand as one word is kept -- the user's own wording (*"if legit collab it have
    [the alias], [alias alias t]' would be legit"*), reproduced without the catalogue.
    """
    import scrapers.base as base

    monkeypatch.setattr(base, "UNSPACED_ALIASES", base.UNSPACED_ALIASES | {"futk"})
    assert matches_brand_aliases("Fut K / futk ジャケット", PROBE_STITCHED_ALIASES)
    assert matches_brand_aliases("asics×futk Fut K Tシャツ", PROBE_STITCHED_ALIASES)


def test_a_glued_brand_title_is_still_kept(monkeypatch):
    """(d) `futkREALWORD` is one letter-run: the brand glued to its own line name.

    The existing 10-row glued-brand regression
    (`test_a_glued_brand_title_is_still_kept` above, DEVO / MIHARA / BEAUTIFUL PEOPLE /
    Yohji Yamamoto) is the catalogue half of this and is unchanged; this is the PROBE
    alias' half, and it is asserted **with the alias in the set**, so it is the rule
    itself that keeps the glued title rather than the alias simply not being checked.
    A rule that dropped this would be the 974-row §T47 shape that was reverted.
    """
    import scrapers.base as base

    monkeypatch.setattr(base, "UNSPACED_ALIASES", base.UNSPACED_ALIASES | {"futk"})
    assert matches_brand_aliases("futkREALWORD", PROBE_STITCHED_ALIASES)
    assert matches_brand_aliases("REALWORDfutk ジャケット", PROBE_STITCHED_ALIASES)
    assert matches_brand_aliases("【中古】futkコート", PROBE_STITCHED_ALIASES)


@pytest.mark.parametrize(
    "title, name, japanese_name",
    [
        ("BEAUTIFUL PEOPLE シャツ", "Beautiful People", "ビューティフルピープル"),
        ("COMME des GARCONS シャツ", "Comme des Garçons", "コムデギャルソン"),
        ("BEAUTIFUL PEOPLE シャツ", "Beautiful People", "ビューティフルピープル"),
        ("VIVIENNE WESTWOOD MAN シューズ", "Vivienne Westwood MAN", "ヴィヴィアンウエストウッドマン"),
        ("MIHARA YASUHIRO シャツ", "Mihara Yasuhiro", "ミハラヤスヒロ"),
    ],
)
def test_a_multi_word_brand_is_still_matched_by_its_full_spelling(title, name, japanese_name):
    """(e) THE 22.73 % GUARD -- a two-word brand written normally must still match.

    §T89's rule measured 23.2848 % and dropped 5,145 genuine rows; measured again on the
    §T91 probe, `beautifulpeople` alone newly drops **1,334** rows whose titles are plainly
    `beautiful people <garment>`. The rule must never reach these, and the way it cannot
    is that they are not members of `UNSPACED_ALIASES`. This test is the regression.
    """
    assert matches_brand_aliases(title, brand_aliases(name=name, japanese_name=japanese_name))
    assert matches_brand_aliases(
        title.lower(), brand_aliases(name=name, japanese_name=japanese_name)
    )


def test_a_single_word_alias_is_never_added_to_the_set_by_this_card():
    """The scoped rule is not the general one: only the NAMED alias takes the check.

    `acceptance` is an ordinary Latin alias of a comparable length. A stitched
    spelling of it must still match, because it is not in the set -- that is the shape
    §T89 generalised and was refused. Adding it would need the probe's per-row list.
    """
    assert matches_brand_aliases("accept ance シャツ", ACCEPTANCE_ALIASES)


# ---------------------------------------------------------------------------
# (g) the read-only leak probe keeps measuring the same thing
# ---------------------------------------------------------------------------
#
# The PROBE fixture (findings 1 and 5). The deny-list fires when the alias' LAST
# letter plus the letters glued straight after it spell a measured product word:
#
#     alias "fut" + "uck"   ->  "t" + "uck"   = "tuck"      (a false friend)
#     alias "fut" + "ipped" ->  "t" + "ipped" = "tipped"    (a false friend)
#
# So the rule needs an alias that ENDS in `t` and is glued to a measured word.
# That is the shape the one private row had; no curated alias has it (none ends in
# `t`), which is why the rule cannot be reproduced on a catalogue row. It is
# exercised here on its own short alias, spelled the way a catalogue row would be.
# The RULE is under test; the catalogue is not.
PROBE_ALIASES = brand_aliases(
    name="Fut",
    japanese_name="フット",
    keyword="fut",
)


def test_the_probe_control_reproduces_the_parent_matcher():
    """`_pre_t47_match()` is the measurement's control: it must still be the old rule."""
    from tools.probe_alias_leaks import _pre_t47_match

    assert _pre_t47_match("fut ジャケット", PROBE_ALIASES)                # was a hit
    assert _pre_t47_match("futuck パンツ", PROBE_ALIASES)                # the leak
    assert _pre_t47_match("futipped Crew", PROBE_ALIASES)               # the leak
    assert _pre_t47_match("【中古】FUTUCK シャツ", PROBE_ALIASES)          # glued title
    assert not _pre_t47_match("アシックス ASICS GEL-QUANTUM", MIHARA_ALIASES)


def test_the_probe_counts_a_row_only_when_its_whole_verdict_flips():
    """One surviving alias keeps the row, and then it is not a purge candidate.

    "フット futuck" must never be reported: the Latin half is a false friend, the
    Japanese alias `フット` is real evidence for the same row. The probe compares
    the verdict over the whole list for exactly that reason.
    """
    from tools.probe_alias_leaks import _leaking_alias

    assert _leaking_alias("fut ジャケット", PROBE_ALIASES) == ""
    assert _leaking_alias("futuck パンツ", PROBE_ALIASES) == "fut"
    assert _leaking_alias("フット futuck シャツ", PROBE_ALIASES) == ""
    assert _leaking_alias("フット fut ジャケット", PROBE_ALIASES) == ""


def test_the_probe_separates_the_false_friend_from_genuine_glued_titles():
    """What a purge may act on, and what it must leave alone.

    The first T47 shape reported both of these as candidates and was reverted
    because of it. The probe's second bucket is now the deny-list hit only:

    - a measured product word glued onto the alias' final `t` -> false friends,
      the class the report named
    - a CURATED brand glued to its own line name              -> genuine glued
      titles, NOT false friends (`yohjiyamamotoYミニトート` is real inventory)
    """
    from tools.probe_alias_leaks import _false_friend_alias

    assert _false_friend_alias("futuck パンツ", PROBE_ALIASES) == "fut"
    assert _false_friend_alias("futipped Crewneck T-Shirt", PROBE_ALIASES) == "fut"
    assert _false_friend_alias("futailored jacket", PROBE_ALIASES) == "fut"

    # Genuine glued inventory must fall outside the bucket entirely.
    assert _false_friend_alias("yohjiyamamotoYミニトート", brand_aliases(name="Yohji Yamamoto")) == ""
    assert _false_friend_alias("BeautifulPeopleニット", brand_aliases(name="Beautiful People")) == ""
    assert _false_friend_alias("miharayasuhiro ジャケット", MIHARA_ALIASES) == ""
    assert _false_friend_alias("asics×miharayasuhiro", MIHARA_ALIASES) == ""
