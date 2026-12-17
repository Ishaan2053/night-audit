from py_sample import discounted, ships_free


def test_applies_the_discount() -> None:
    assert discounted(200, 10) == 180


# Weak on purpose: without a test for exactly 50, the mutant `total > 50` survives.
def test_ships_large_orders_for_free() -> None:
    assert ships_free(80)
    assert not ships_free(10)
