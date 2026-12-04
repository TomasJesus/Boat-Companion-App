import json

import pytest

import protocol as p


def test_encode_is_compact_and_round_trips():
    msg = {"t": "tel", "lat": 54.9, "arm": "disarmed", "route": None}
    line = p.encode(msg)
    assert " " not in line
    assert "\n" not in line
    assert json.loads(line) == msg
    assert p.decode(line) == p.Decoded(msg, None)


def test_encode_refuses_messages_without_a_type():
    with pytest.raises(p.ProtocolError):
        p.encode({"id": 1})
    with pytest.raises(p.ProtocolError):
        p.encode({"t": 5})


def test_encode_refuses_values_json_cannot_carry():
    with pytest.raises(p.ProtocolError):
        p.encode({"t": "tel", "lat": float("nan")})
    with pytest.raises(p.ProtocolError):
        p.encode({"t": "tel", "x": object()})


def test_encode_enforces_the_line_limit_including_newline():
    overhead = len(p.encode({"t": "x", "d": ""}))
    fits = {"t": "x", "d": "a" * (p.MAX_LINE - 1 - overhead)}
    assert len(p.encode(fits)) + 1 == p.MAX_LINE
    with pytest.raises(p.ProtocolError):
        p.encode({"t": "x", "d": "a" * (p.MAX_LINE - overhead)})


@pytest.mark.parametrize(
    ("line", "problem"),
    [
        ("not json", p.WHY_BAD_JSON),
        ('{"t":"tel"', p.WHY_BAD_JSON),
        ("[1,2]", p.WHY_NO_TYPE),
        ('{"lat":1}', p.WHY_NO_TYPE),
        ('{"t":7}', p.WHY_NO_TYPE),
        ('{"t":"x","d":"' + "a" * p.MAX_LINE + '"}', p.WHY_TOO_LONG),
    ],
)
def test_decode_reports_bad_lines_without_raising(line, problem):
    assert p.decode(line) == p.Decoded(None, problem)


@pytest.mark.parametrize(
    ("value", "expected"),
    [(1, 1), (42, 42), (0, None), (-3, None), (True, None), ("1", None), (1.0, None), (None, None)],
)
def test_command_id_accepts_only_positive_integers(value, expected):
    assert p.command_id({"t": "ping", "id": value}) == expected


def test_temporary_protocol_is_marked():
    assert p.PROTO.startswith("temp-")


# ---- route text, chunks, checksum ----

ROUTE = {"start": [54.9, 9.78], "wp": [[54.901, 9.781], [54.902, 9.782]], "end": [54.9, 9.783],
         "fence": [[54.89, 9.77], [54.91, 9.77], [54.91, 9.79], [54.89, 9.79]]}


def test_route_text_round_trips_with_six_decimals():
    route = {**ROUTE, "start": [54.123456789, 9.987654321]}
    text = p.route_text(route)
    assert " " not in text
    assert p.parse_route_text(text)["start"] == [54.123457, 9.987654]


def test_chunks_join_back_to_the_text():
    text = p.route_text(ROUTE)
    pieces = p.split_chunks(text, 30)
    assert all(len(x) <= 30 for x in pieces)
    assert "".join(pieces) == text


def test_route_id_and_crc_are_stable():
    text = p.route_text(ROUTE)
    assert p.crc32_hex("123456789") == "cbf43926"  # the standard CRC-32 check value
    assert p.route_id(text) == "r" + p.crc32_hex(text)
    assert len(p.route_id(text)) <= p.MAX_ROUTE_ID


def test_every_chunk_message_fits_in_a_line():
    worst = '"' * p.CHUNK_SIZE  # every character escaped
    assert len(p.encode({"t": p.ROUTE_CHUNK, "id": 10**9, "i": p.MAX_CHUNKS - 1, "d": worst})) < p.MAX_LINE


def test_the_largest_route_fits_in_the_chunk_limit():
    route = {**ROUTE, "wp": [[-89.123456, -179.123456]] * p.MAX_WAYPOINTS,
             "fence": [[-89.123456, -179.123456]] * p.MAX_FENCE_CORNERS}
    assert len(p.split_chunks(p.route_text(route))) <= p.MAX_CHUNKS


@pytest.mark.parametrize(
    "change",
    [
        {"start": None}, {"start": [91, 0]}, {"end": [0, 181]}, {"end": [0]}, {"start": [True, 1]},
        {"start": [float("nan"), 0]}, {"wp": []}, {"wp": [[0, 0]] * (p.MAX_WAYPOINTS + 1)},
        {"fence": [[0, 0], [1, 1]]}, {"fence": [[0, 0]] * (p.MAX_FENCE_CORNERS + 1)}, {"wp": "x"},
    ],
)
def test_route_problem_finds_bad_shapes(change):
    assert p.route_problem({**ROUTE, **change}) is not None


def test_route_problem_accepts_a_good_route():
    assert p.route_problem(ROUTE) is None
    assert p.route_problem([1, 2]) is not None
    assert p.parse_route_text("not json") is None
