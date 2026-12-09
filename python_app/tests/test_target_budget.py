"""Per-sweep consignment budget rotation (TASKS.md section T2) and sweep order (§T29).

Seeding one target per brand per consignment store takes the sweep from 20 to 200
consignment targets. The cap keeps a sweep bounded; the rotation (`last_scanned_at`
ascending, never-scanned first) is what stops a cap from starving the tail of the
brand list forever. `interleave_platforms()` then round-robins the platforms, so a
sweep that is killed part-way has still advanced every store -- the opposite of the
`platform ASC` order that let Mercari own the first hour of every sweep.
Pure functions, no DB and no browser.
"""
from worker import interleave_platforms, select_targets_for_scan


def _target(target_id, platform, last_scanned_at=None):
    return {"id": target_id, "platform": platform, "last_scanned_at": last_scanned_at}


def test_cap_is_per_platform_and_prefers_never_scanned_targets():
    targets = [
        _target(1, "trefac", "2026-10-20 09:00:00"),
        _target(2, "trefac", None),
        _target(3, "trefac", "2026-10-19 09:00:00"),
        _target(4, "vector_park", "2026-10-21 09:00:00"),
        _target(5, "vector_park", None),
        _target(6, "vector_park", "2026-10-18 09:00:00"),
    ]

    kept = select_targets_for_scan(targets, per_platform_cap=2)

    assert [t["id"] for t in kept] == [2, 3, 5, 6]


def test_platforms_outside_the_budget_are_never_capped():
    targets = [_target(i, "rakuten") for i in range(1, 6)]
    targets += [_target(i, "mercari") for i in range(10, 13)]

    assert len(select_targets_for_scan(targets, per_platform_cap=2)) == len(targets)


def test_zero_means_scan_everything():
    targets = [_target(i, "kindal") for i in range(1, 6)]

    assert len(select_targets_for_scan(targets, per_platform_cap=0)) == 5


def test_rotation_advances_after_the_oldest_targets_are_marked():
    targets = [_target(1, "kindal"), _target(2, "kindal"), _target(3, "kindal")]

    first = select_targets_for_scan(targets, per_platform_cap=2)
    assert [t["id"] for t in first] == [1, 2]

    # `worker.run_scan` stamps what it scanned; the next sweep must not re-pick it.
    for target in first:
        target["last_scanned_at"] = "2026-10-26 09:00:00"

    second = select_targets_for_scan(targets, per_platform_cap=2)
    assert [t["id"] for t in second] == [3, 1]


def test_platform_names_are_matched_case_insensitively():
    targets = [_target(1, "Trefac"), _target(2, "trefac"), _target(3, "trefac")]

    assert [t["id"] for t in select_targets_for_scan(targets, per_platform_cap=1)] == [1]


# ---------------------------------------------------------------------------
# Sweep order (§T29): every platform advances before any platform repeats
# ---------------------------------------------------------------------------
def test_interleave_touches_every_platform_before_any_platform_repeats():
    targets = [_target(i, "mercari") for i in range(1, 4)]
    targets += [_target(i, "rakuten") for i in range(10, 12)]
    targets += [_target(20, "kindal")]

    order = [t["platform"] for t in interleave_platforms(targets)]

    assert order[:3] == ["mercari", "rakuten", "kindal"]
    assert len(order) == len(targets)


def test_interleave_starts_each_platform_from_its_stalest_target():
    targets = [
        _target(1, "trefac", "2026-11-01 09:00:00"),
        _target(2, "trefac", None),
        _target(3, "mercari", "2026-11-02 09:00:00"),
        _target(4, "mercari", "2026-10-30 09:00:00"),
    ]

    assert [t["id"] for t in interleave_platforms(targets)] == [2, 4, 1, 3]


def test_a_sweep_cut_short_has_still_touched_every_platform():
    targets = [_target(i, "mercari") for i in range(1, 9)]
    targets += [_target(i, "kindal") for i in range(20, 28)]

    half = interleave_platforms(targets)[:8]

    assert {t["platform"] for t in half} == {"mercari", "kindal"}
    assert len(half) == 8


def test_interleaving_an_empty_sweep_is_empty():
    assert interleave_platforms([]) == []


def test_interleave_keeps_every_target_exactly_once():
    targets = [_target(i, "trefac") for i in range(1, 4)]
    targets += [_target(i, "mercari") for i in range(10, 14)]

    ids = [t["id"] for t in interleave_platforms(targets)]

    assert sorted(ids) == sorted(t["id"] for t in targets)
    assert len(ids) == len(set(ids))
