"""HTML-only localization. API error wording and protocol values stay stable."""
import copy
import json
from pathlib import Path
from django.conf import settings
from django.middleware.locale import LocaleMiddleware
from django.utils import translation

_catalog = {}
for _name in ('messages.json', 'system.json'):
    _catalog.update(json.loads((Path(__file__).parent / 'frontend/src/locales' / _name).read_text(encoding='utf-8')))
_names = {
    'device': ('Thiết bị', 'Device'), 'cabinet': ('Tủ', 'Cabinet'),
    'rack': ('Rack', 'Rack'), 'shelf': ('Tầng kệ', 'Shelf'), 'bin': ('Ô chứa', 'Bin'),
    'item': ('Hàng hóa', 'Item'), 'stock': ('Tồn kho', 'Stock'),
    'operation': ('Thao tác thiết bị', 'Operation'), 'ledger': ('Sổ kho', 'Ledger'),
    'runtime event': ('Sự kiện thiết bị', 'Runtime event'), 'category': ('Danh mục', 'Category'),
    'audit log': ('Nhật ký kiểm toán', 'Audit log'),
    'physical transaction': ('Giao dịch thực tế', 'Physical transaction'),
    'outbox': ('Hàng chờ gửi', 'Outbox'), 'receipt': ('Xác nhận nhận dữ liệu', 'Receipt'),
    'legacy import': ('Lần nhập dữ liệu cũ', 'Legacy import'),
    'role definition': ('Định nghĩa vai trò', 'Role definition'),
    'role permission': ('Quyền của vai trò', 'Role permission'),
    'rack status': ('Trạng thái rack', 'Rack status'),
    'environment status': ('Số đo môi trường', 'Environment reading'),
    'alarm': ('Cảnh báo', 'Alarm'),
    'inventory transaction': ('Giao dịch kho', 'Inventory transaction'),
    'system setting': ('Cấu hình hệ thống', 'System setting'),
}
for _key, _pair in list(_names.items()):
    _names[_key + 's'] = (_pair[0], _pair[1] + 's')
_names['categories'] = ('Danh mục', 'Categories')
_names['categorys'] = _names['categories']
_names['shelfs'] = ('Tầng kệ', 'Shelves')
_names['shelves'] = _names['shelfs']
_names['stocks'] = ('Bản ghi tồn kho', 'Stock records')
_names['outboxs'] = ('Hàng chờ gửi', 'Outboxes')
_names['inventory'] = ('Kho hàng', 'Inventory')
_exact = {str(text).lower(): pair for key, pair in _catalog.items() for text in (key, *pair)}


def ui_text(value):
    text = str(value)
    pair = _names.get(text.lower()) or _catalog.get('field.' + text.lower().replace(' ', '_')) or _exact.get(text.lower())
    return pair[0 if translation.get_language().startswith('vi') else 1] if pair else value


def system_text(value, category='status'):
    pair = _catalog.get(f'enum.{category}.{value}')
    return pair[0 if translation.get_language().startswith('vi') else 1] if pair else ui_text(value)


class InterfaceLocaleMiddleware(LocaleMiddleware):
    def process_request(self, request):
        # Without an explicit choice the interface is English, whatever the browser language.
        if request.path.startswith('/api/') or settings.LANGUAGE_COOKIE_NAME not in request.COOKIES:
            translation.activate('en')
            request.LANGUAGE_CODE = 'en'
        else:
            super().process_request(request)


def localized_options(opts):
    result = copy.copy(opts)
    result.verbose_name = ui_text(opts.verbose_name)
    result.verbose_name_plural = ui_text(opts.verbose_name_plural)
    return result


class LocalizedAdmin:
    def formfield_for_dbfield(self, db_field, request, **kwargs):
        field = super().formfield_for_dbfield(db_field, request, **kwargs)
        if field is not None:
            field.label = ui_text(db_field.verbose_name)
            if db_field.name in {'permissions', 'user_permissions'} and hasattr(field, 'label_from_instance'):
                field.label_from_instance = permission_label
        return field

    def _localize_response(self, response):
        context = getattr(response, 'context_data', None)
        if context:
            opts = context.get('opts')
            if opts:
                context['opts'] = localized_options(opts)
                if context.get('cl'):
                    context['cl'].opts = context['opts']
                if context.get('title'):
                    # Titles contain system model labels, never object names.
                    for label in sorted((opts.verbose_name_plural, opts.verbose_name), key=lambda value: len(str(value)), reverse=True):
                        context['title'] = str(context['title']).replace(str(label), str(ui_text(label)))
        return response

    def changelist_view(self, *args, **kwargs):
        return self._localize_response(super().changelist_view(*args, **kwargs))

    def changeform_view(self, *args, **kwargs):
        return self._localize_response(super().changeform_view(*args, **kwargs))


def permission_label(permission):
    """Translate generated permission labels; preserve custom permission names."""
    actions = {'add': ('Thêm', 'Can add'), 'change': ('Sửa', 'Can change'),
               'delete': ('Xóa', 'Can delete'), 'view': ('Xem', 'Can view')}
    action = permission.codename.split('_', 1)[0]
    if action not in actions or permission.codename != f'{action}_{permission.content_type.model}':
        return permission.name
    label = actions[action][0 if translation.get_language().startswith('vi') else 1]
    return f'{label} {ui_text(permission.content_type.name)}'
