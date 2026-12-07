from django import template
from Server.ui_locale import ui_text, system_text
from django.utils.html import escape
from django.utils.safestring import mark_safe
import re

register = template.Library()
register.filter('ui_text', ui_text)


@register.filter
def system_choice(value, spec):
    if getattr(spec, 'field_path', None) in {'status', 'state', 'result', 'kind', 'source_type', 'device_type'}:
        return system_text(value)
    return value


@register.filter
def readonly_system_value(value, field):
    name = field.field.get('name')
    if name in {'source_type', 'device_type', 'domain', 'status', 'state', 'kind', 'result', 'severity', 'action', 'resource', 'configuration_status', 'execution_state'}:
        category = name if name in {'kind', 'action', 'resource'} else 'status'
        return system_text(value, category)
    return value


@register.filter
def system_cell(value):
    """Translate only stable enum columns, never object/name/note cells."""
    source = str(value)
    match = re.search(r'\bclass="[^"]*\bfield-(status|state|kind|result|severity|action|resource|source_type|execution_state|device_type)\b', source)
    content = re.search(r'>([^<>]+)</td>$', source)
    if not match or not content:
        return value
    category = match[1] if match[1] in {'kind', 'action', 'resource'} else 'status'
    text = str(escape(system_text(content[1], category)))
    return mark_safe(source[:content.start(1)] + text + source[content.end(1):])
