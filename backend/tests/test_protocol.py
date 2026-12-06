import json

import pytest

import protocol as p


def test_encode_is_compact_ascii_and_round_trips():
    msg = {"t": "tel", "lat": 54.9, "arm": "disarmed", "route": None, "text": "Sønderborg"}
    line = p.encode(msg)
    assert " " not in line.replace("S\\u00f8nderborg", "")
    assert "\n" not in line
    assert line.isascii()  # PROTOCOL.md section 3: ASCII only
    assert json.loads(line) == msg
    assert p.decode(line) == p.Decoded(msg, None)


def test_protocol_version_is_1():
    assert p.PROTO == 1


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


@pytest.mark.parametrize("limit", [p.MAX_APP_LINE, p.MAX_BOAT_LINE])
def test_encode_enforces_the_line_limit_including_newline(limit):
    overhead = len(p.encode({"t": "x", "d": ""}))
    fits = {"t": "x", "d": "a" * (limit - 1 - overhead)}
    assert len(p.encode(fits, limit)) + 1 == limit
    with pytest.raises(p.ProtocolError):
        p.encode({"t": "x", "d": "a" * (limit - overhead)}, limit)


def test_run_file_lines_have_no_limit():
    assert len(p.encode({"t": "srun", "d": "a" * 5000}, limit=None)) > 5000
    assert p.decode('{"t":"x","d":"' + "a" * 5000 + '"}', limit=None).msg is not None


@pytest.mark.parametrize(
    ("line", "problem"),
    [
        ("not json", p.WHY_BAD_JSON),
        ('{"t":"tel"', p.WHY_BAD_JSON),
        ("[1,2]", p.WHY_NO_TYPE),
        ('{"lat":1}', p.WHY_NO_TYPE),
        ('{"t":7}', p.WHY_NO_TYPE),
        ('{"t":"x","d":"' + "a" * p.MAX_BOAT_LINE + '"}', p.WHY_TOO_LONG),
    ],
)
def test_decode_reports_bad_lines_without_raising(line, problem):
    assert p.decode(line) == p.Decoded(None, problem)


@pytest.mark.parametrize(
    ("value", "expected"),
    [(1, 1), (42, 42), (p.MAX_ID, p.MAX_ID), (p.MAX_ID + 1, None), (0, None), (-3, None),
     (True, None), ("1", None), (1.0, None), (None, None)],
)
def test_command_id_accepts_only_1_to_max(value, expected):
    assert p.command_id({"t": "ping", "id": value}) == expected


def test_auth_mac_matches_the_check_value_in_protocol_md():
    assert p.KEY == "SPRO3G11D"
    assert p.auth_mac("9f3a61c07be24d18") == "ac48f70fd29a0003"


# ---- route text, chunks, checksum ----

ROUTE = {"start": [54.909889, 9.782853], "wp": [[54.910302, 9.7819], [54.91075, 9.78312]],
         "end": [54.90995, 9.7834],
         "fence": [[54.9095, 9.7812], [54.9112, 9.7812], [54.9112, 9.7841], [54.9095, 9.7841]]}


def test_route_text_is_the_example_in_protocol_md():
    text = p.route_text(ROUTE)
    assert text == ('{"start":[54.909889,9.782853],"wp":[[54.910302,9.781900],[54.910750,9.783120]],'
                    '"end":[54.909950,9.783400],"fence":[[54.909500,9.781200],[54.911200,9.781200],'
                    '[54.911200,9.784100],[54.909500,9.784100]]}')
    assert (len(text), p.crc32_hex(text), p.route_id(text)) == (200, "12a84a1c", "r12a84a1c")
    assert len(p.split_chunks(text)) == 2


def test_route_text_rounds_to_six_decimals_and_parses_back():
    text = p.route_text({**ROUTE, "start": [54.123456789, 9.987654321]})
    assert p.parse_route_text(text)["start"] == [54.123457, 9.987654]


def test_chunks_join_back_to_the_text():
    text = p.route_text(ROUTE)
    pieces = p.split_chunks(text, 30)
    assert all(len(x) <= 30 for x in pieces)
    assert "".join(pieces) == text
    assert p.split_chunks("", 30) == []
    assert p.piece_count(301, 300) == 2 and p.piece_count(300, 300) == 1 and p.piece_count(0, 300) == 0


def test_crc_check_value():
    assert p.crc32_hex("123456789") == "cbf43926"


def test_every_route_chunk_line_fits_256_bytes():
    worst = '"' * 12 + "9" * (p.ROUTE_PIECE - 12)  # a piece holds at most the 12 quotes of the keys
    line = p.encode({"t": p.ROUTE_CHUNK, "id": p.MAX_ID, "i": 99999, "d": worst}, p.MAX_APP_LINE)
    assert len(line) + 1 <= p.MAX_APP_LINE


def test_every_run_chunk_line_fits_768_bytes():
    worst = '"' * p.RUN_PIECE  # every byte escaped
    line = p.encode({"t": p.RUN_CHUNK, "run": "r261206_142310_9", "i": 99999, "n": 99999, "d": worst}, p.MAX_BOAT_LINE)
    assert len(line) + 1 <= p.MAX_BOAT_LINE


def test_routes_have_no_size_limit():
    route = {**ROUTE, "wp": [[54.91, 9.782]] * 5000, "fence": [[54.9, 9.78]] * 500}
    assert p.route_problem(route) is None
    assert p.route_problem({**ROUTE, "wp": []}) is None  # straight from start to end


@pytest.mark.parametrize(
    "change",
    [
        {"start": None}, {"start": [91, 0]}, {"end": [0, 181]}, {"end": [0]}, {"start": [True, 1]},
        {"start": [float("nan"), 0]}, {"wp": [[0]]}, {"fence": [[0, 0], [1, 1]]}, {"wp": "x"},
    ],
)
def test_route_problem_finds_bad_shapes(change):
    assert p.route_problem({**ROUTE, **change}) is not None


def test_route_problem_accepts_a_good_route():
    assert p.route_problem(ROUTE) is None
    assert p.route_problem([1, 2]) is not None
    assert p.parse_route_text("not json") is None
