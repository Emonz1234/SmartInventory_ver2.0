"""Headless language switching; never starts a controller or opens a COM port."""
import os
os.environ.setdefault('QT_QPA_PLATFORM', 'offscreen')
import pytest
pytest.importorskip('PyQt6')
from PyQt6 import QtCore, QtWidgets
from Simulation import i18n
from Simulation.main import MainWindow


def test_language_roundtrip_preserves_controls_and_sensor_values(tmp_path, monkeypatch):
    app = QtWidgets.QApplication.instance() or QtWidgets.QApplication([])
    monkeypatch.setattr(i18n, 'settings', QtCore.QSettings(str(tmp_path / 'locale.ini'), QtCore.QSettings.Format.IniFormat))
    win = MainWindow()
    group = win.uic.rackGroupList[0]
    group.serialPort.setEditText('COM_TEST_42')
    group.faultKind.setCurrentIndex(2)
    fault_value = group.faultKind.currentData()
    group.temperature.display(26.5)
    group.light.display(True)
    for language in ('vi', 'en', 'vi'):
        i18n.set_language(language)
        app.processEvents()
        assert group.runButton.text() == i18n.tr('Start Simulating')
        assert group.temperature.heading.text().endswith(i18n.tr('Temperature') + ' (°C)')
        assert i18n.tr('Simulation Monitor') in win.windowTitle()
        assert group.serialPort.currentText() == 'COM_TEST_42'
        assert group.faultKind.currentData() == fault_value
        assert group.temperature.number == 26.5
        assert group.temperature.reading.text() == ('26,50' if language == 'vi' else '26.50')
        assert group.light.reading.text() == i18n.tr('ON')
        assert i18n.settings.value(i18n.LANGUAGE_KEY) == language
        assert not win.rack_group
    assert len(win.uic.rackGroupList) == 22
    win.close()
    app.processEvents()


def test_catalog_has_both_languages_and_matching_placeholders():
    import re
    for key, pair in i18n.MESSAGES.items():
        assert isinstance(pair, list) and len(pair) == 2, key
        assert all(isinstance(value, str) and value.strip() for value in pair), key
        # Symbolic keys (productFilter.count) hold no text: compare the two languages instead.
        symbolic = re.fullmatch(r'[a-z]\w*(\.\w+)+', key)
        expected = set(re.findall(r'\{\d+\}', pair[0] if symbolic else key))
        for text in pair:
            actual = set(re.findall(r'\{\d+\}', text))
            # The optional English plural suffix has no Vietnamese counterpart.
            if key in ('· {0} command{1} waiting', ' · {0} command{1} waiting', '{0} movement step{1}'):
                actual.add('{1}')
            assert actual == expected, key
