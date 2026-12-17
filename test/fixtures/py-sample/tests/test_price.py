from py_sample import discounted


def test_applies_the_discount() -> None:
    assert discounted(200, 10) == 180
