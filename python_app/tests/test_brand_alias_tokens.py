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
`MASUBOYS BAGGY JEANS`, `ANCELLMDENIM WIDE SLACKS`, `UJOHSTUDIOUS`,
`JULIUSBerg Hoodie`, `YohjiYamamotoPOUR HOMME`). A brand glued to its own line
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
