"""Desktop adapter for the same bilingual catalog used by Server and IPC."""
import json
import re
import weakref
from pathlib import Path
from PyQt6 import QtCore, QtWidgets

CATALOG = Path(__file__).resolve().parents[1] / 'Server/frontend/src/locales'
MESSAGES = {}
for filename in ('messages.json', 'system.json'):
    MESSAGES.update(json.loads((CATALOG / filename).read_text(encoding='utf-8')))
EXACT = {text: pair for key, pair in MESSAGES.items() for text in (key, *pair)}
PATTERNS = []
for key, pair in MESSAGES.items():
    if not re.search(r'\{\d+\}', key):
        continue
    for template in set((key, *pair)):
        indices = [int(n) for n in re.findall(r'\{(\d+)\}', template)]
        pieces = re.split(r'\{\d+\}', template)
        PATTERNS.append((sum(map(len, pieces)), re.compile('^' + '(.*?)'.join(map(re.escape, pieces)) + '$', re.S), indices, pair))
PATTERNS.sort(key=lambda item: item[0], reverse=True)
settings = QtCore.QSettings('SmartInventory', 'Simulation')
# Not 'smartInventory.language': older versions stored 'vi' there without the user choosing it.
LANGUAGE_KEY = 'interface.language'
_language = 'vi' if settings.value(LANGUAGE_KEY) == 'vi' else 'en'
QtCore.QLocale.setDefault(QtCore.QLocale('vi_VN' if _language == 'vi' else 'en_GB'))


class LanguageSignal:
    """Weak subscriptions also survive headless QApplication recreation."""
    def __init__(self):
        self.callbacks = []

    def connect(self, callback):
        self.callbacks.append(weakref.WeakMethod(callback))

    def emit(self):
        live = []
        for reference in self.callbacks:
            callback = reference()
            if callback is None:
                continue
            try:
                callback()
                live.append(reference)
            except RuntimeError as exc:
                if 'has been deleted' not in str(exc):
                    raise
        self.callbacks = live


class LanguageEvents:
    def __init__(self):
        self.changed = LanguageSignal()


events = LanguageEvents()


def language():
    return _language


def tr(value, *args):
    value = str(value)
    pair = EXACT.get(value)
    if pair:
        result = pair[_language == 'en']
        return re.sub(r'\{(\d+)\}', lambda match: str(args[int(match[1])]) if int(match[1]) < len(args) else '', result) if args else result
    for _, pattern, indices, pair in PATTERNS:
        match = pattern.fullmatch(value)
        if match:
            values = dict(zip(indices, match.groups()))
            return re.sub(r'\{(\d+)\}', lambda m: values.get(int(m[1]), ''), pair[_language == 'en'])
    return value


def set_language(value):
    global _language
    if value not in ('vi', 'en'):
        return
    _language = value
    settings.setValue(LANGUAGE_KEY, value)
    QtCore.QLocale.setDefault(QtCore.QLocale('vi_VN' if value == 'vi' else 'en_GB'))
    events.changed.emit()


class LocalizedText:
    """Keep canonical copy so repeated switching never edits protocol state."""
    def setText(self, value):
        self._source_text = str(value)
        super().setText(tr(value))

    def setToolTip(self, value):
        self._source_tip = str(value)
        super().setToolTip(tr(value))

    def _retranslate(self):
        if hasattr(self, '_source_text'):
            super().setText(tr(self._source_text))
        if hasattr(self, '_source_tip'):
            super().setToolTip(tr(self._source_tip))

    def __init__(self, text='', *args, **kwargs):
        super().__init__('', *args, **kwargs)
        self.setText(text)
        events.changed.connect(self._retranslate)


class Label(LocalizedText, QtWidgets.QLabel):
    pass


class Button(LocalizedText, QtWidgets.QPushButton):
    pass


class CheckBox(LocalizedText, QtWidgets.QCheckBox):
    pass


class ComboBox(QtWidgets.QComboBox):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._source_items = []
        self._source_tip = ''
        events.changed.connect(self._retranslate)

    def addItem(self, text, userData=None):
        self._source_items.append(str(text))
        super().addItem(tr(text), userData)

    def setToolTip(self, value):
        self._source_tip = value
        super().setToolTip(tr(value))

    def _retranslate(self):
        # Preserve editable COM text and stable currentData values.
        index, current = self.currentIndex(), self.currentText()
        editable_value = self.isEditable() and (index < 0 or current != self.itemText(index))
        blocker = QtCore.QSignalBlocker(self)
        for index, source in enumerate(self._source_items):
            self.setItemText(index, tr(source))
        if editable_value:
            self.setEditText(current)
        super().setToolTip(tr(self._source_tip))
        del blocker
