import re

from app.session_log import SessionLog, utc_stamp

from conftest import log_lines


def new_log(folder, kind="sim"):
    return SessionLog(folder, link_kind=kind, link_description="test boat", proto="temp-1")


def test_header_names_the_link_and_marks_the_simulator(tmp_path):
    log = new_log(tmp_path)
    header = [line for line in log.path.read_text(encoding="utf-8").splitlines() if line.startswith("#")]
    assert any("link: sim (test boat)" in line and "SIMULATED" in line for line in header)
    assert any("protocol temp-1" in line for line in header)
    assert re.fullmatch(r"log_\d{6}_\d{6}\.txt", log.path.name)


def test_real_links_are_not_marked_simulated(tmp_path):
    log = new_log(tmp_path, kind="ble")
    assert "SIMULATED" not in log.path.read_text(encoding="utf-8")


def test_lines_are_written_unchanged_and_flushed_at_once(tmp_path):
    log = new_log(tmp_path)
    line = '{"t":"tel","lat":54.911,"text":"a b"}'
    log.rx(line)
    log.tx('{"t":"ping","id":1}')
    # Read while the log is still open: every line must already be on disk.
    rows = log_lines(log)
    assert rows[0][1:] == ["unlabelled", "RX", line]
    assert rows[1][1:] == ["unlabelled", "TX", '{"t":"ping","id":1}']
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", rows[0][0])


def test_tabs_and_newlines_cannot_break_the_columns(tmp_path):
    log = new_log(tmp_path)
    log.rx("bad\tline\r\nwith breaks")
    assert log_lines(log)[0][3] == "bad line  with breaks"


def test_labels_and_notes(tmp_path):
    log = new_log(tmp_path)
    log.set_label("clean water")
    log.note("boat in the water")
    rows = log_lines(log)
    assert rows[0][1:] == ["clean water", "LABEL", "clean water"]
    assert rows[1][1:] == ["clean water", "NOTE", "boat in the water"]


def test_two_logs_in_the_same_second_get_different_files(tmp_path):
    first = new_log(tmp_path)
    second = new_log(tmp_path)
    assert first.path != second.path
    assert first.ok and second.ok


def test_an_unwritable_folder_does_not_crash(tmp_path):
    blocker = tmp_path / "logs"
    blocker.write_text("a file where the folder should be")
    log = new_log(blocker)
    assert not log.ok
    assert log.error
    log.rx("{}")  # ignored, no exception
    log.close()


def test_close_writes_a_last_line(tmp_path):
    log = new_log(tmp_path)
    log.close()
    assert log_lines(log)[-1][2:] == ["INFO", "log closed"]
    log.info("after close")  # ignored, no exception


def test_utc_stamp_format():
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z", utc_stamp())
