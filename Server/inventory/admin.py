from django.contrib import admin
from django.contrib.auth.models import User, Group
from django.contrib.auth.admin import UserAdmin, GroupAdmin
from django.contrib.auth.forms import AuthenticationForm, UserChangeForm
from django.contrib.admin.forms import AdminAuthenticationForm
from django.core.exceptions import ValidationError
from .permissions import allowed, ROLE_PERMISSIONS, business_role
from .models import Device, Cabinet, Rack, Shelf, Bin, Item, Stock, Operation, Ledger, RuntimeEvent, Category, AuditLog, PhysicalTransaction
from Server.ui_locale import LocalizedAdmin, ui_text


class AuditAdmin(LocalizedAdmin, admin.ModelAdmin):
    def has_view_permission(self, request, obj=None):
        return allowed(request.user, 'user.manage', 'ALL')
    def has_module_permission(self, request):
        return self.has_view_permission(request)
    def has_add_permission(self, request):
        return False
    def has_change_permission(self, request, obj=None):
        return False
    def has_delete_permission(self, request, obj=None):
        return False


class DeviceAdmin(AuditAdmin):
    exclude = ("snapshot",)


class PhysicalTransactionAdmin(AuditAdmin):
    exclude = ('payload',)
    list_display = ('transaction_id', 'device', 'status', 'applied_revision', 'error', 'received_at')
    list_filter = ('status', 'device')


admin.site.register(PhysicalTransaction, PhysicalTransactionAdmin)


admin.site.register(Device, DeviceAdmin)
for model in [Cabinet, Rack, Shelf, Bin, Item, Stock, Operation, Ledger, RuntimeEvent, Category, AuditLog]:
    admin.site.register(model, AuditAdmin)


# A legacy is_staff flag or direct Django permission must never bypass RBAC.
admin.site.has_permission = lambda request: allowed(request.user, 'user.manage', 'ALL')


class RoleAdminAuthenticationForm(AdminAuthenticationForm):
    def confirm_login_allowed(self, user):
        AuthenticationForm.confirm_login_allowed(self, user)
        if not allowed(user, 'user.manage', 'ALL'):
            raise ValidationError(self.error_messages['invalid_login'], code='invalid_login',
                                  params={'username': self.username_field.verbose_name})


admin.site.login_form = RoleAdminAuthenticationForm


class RoleUserChangeForm(UserChangeForm):
    def clean_groups(self):
        groups = self.cleaned_data['groups']
        if not self.cleaned_data.get('is_superuser') and (
            groups.count() != 1 or business_role(groups.first()) is None
        ):
            raise ValidationError('Assign exactly one supported business role')
        return groups


class AccountAdmin(LocalizedAdmin, UserAdmin):
    form = RoleUserChangeForm
    def has_module_permission(self, request):
        return allowed(request.user, 'user.manage', 'ALL')

    def has_view_permission(self, request, obj=None):
        return self.has_module_permission(request)

    has_add_permission = has_module_permission
    has_change_permission = has_view_permission

    def has_delete_permission(self, request, obj=None):
        return self.has_module_permission(request)

    def delete_model(self, request, obj):
        super().delete_model(request, obj)
        from .services import refresh
        for device in Device.objects.select_for_update().order_by('pk'):
            refresh(device)

    def delete_queryset(self, request, queryset):
        from django.db import transaction
        from .services import refresh
        with transaction.atomic():
            super().delete_queryset(request, queryset)
            for device in Device.objects.select_for_update().order_by('pk'):
                refresh(device)

    def save_related(self, request, form, formsets, change):
        super().save_related(request, form, formsets, change)
        from django.db import transaction
        from .services import refresh
        with transaction.atomic():
            for device in Device.objects.select_for_update().order_by('pk'):
                refresh(device)

    def user_change_password(self, request, id, form_url=''):
        response = super().user_change_password(request, id, form_url)
        if request.method == 'POST' and response.status_code == 302:
            from django.db import transaction
            from .services import refresh
            with transaction.atomic():
                for device in Device.objects.select_for_update().order_by('pk'):
                    refresh(device)
        return response


class FixedRoleAdmin(LocalizedAdmin, GroupAdmin):
    def has_module_permission(self, request):
        return allowed(request.user, 'role.manage', 'ALL')

    def has_view_permission(self, request, obj=None):
        return self.has_module_permission(request)

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


admin.site.unregister(User)
admin.site.unregister(Group)
admin.site.register(User, AccountAdmin)
admin.site.register(Group, FixedRoleAdmin)

_get_app_list = admin.site.get_app_list
def localized_app_list(request, app_label=None):
    rows = _get_app_list(request, app_label)
    for app in rows:
        app['name'] = ui_text(app['name'])
        for model in app['models']:
            model['name'] = ui_text(model['name'])
    return rows
admin.site.get_app_list = localized_app_list
