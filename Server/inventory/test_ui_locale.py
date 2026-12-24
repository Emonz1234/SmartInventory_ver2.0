from django.contrib.auth.models import User, Group
from django.test import TestCase, Client
from django.utils import translation
from .models import Device, Item
from Server.ui_locale import ui_text
from django.contrib import admin
from django.urls import reverse


class InterfaceLocaleTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.admin = User.objects.create_superuser('locale-admin', '', 'Locale-password-927!')
        cls.device = Device.objects.create(device_id='LOCAL01', name='Dashboard', device_type='IPCSIM')
        cls.item = Item.objects.create(code='L10N', name='Dashboard', unit='pcs')
        cls.operator = User.objects.create_user('locale-operator', password='Operator-password-927!', is_staff=True)
        cls.operator.groups.add(Group.objects.get(name='Operator'))

    def test_admin_language_picker_cookie_and_builtin_login(self):
        client = Client()
        for language, label in [('vi', 'Ngôn ngữ'), ('en', 'Language'), ('vi', 'Ngôn ngữ')]:
            response = client.post('/admin/language/', {'language': language, 'next': '/admin/login/'})
            self.assertEqual(response.status_code, 302)
            self.assertEqual(response.cookies['django_language'].value, language)
            page = client.get('/admin/login/')
            self.assertEqual(page.status_code, 200)
            self.assertEqual(page.headers['Content-Language'], language)
            self.assertContains(page, label)
            self.assertContains(page, 'Tên đăng nhập' if language == 'vi' else 'Username')
            self.assertContains(page, 'Chuyển đến nội dung chính' if language == 'vi' else 'Skip to main content')

    def test_default_is_english_whatever_the_browser_prefers(self):
        page = Client().get('/admin/login/', headers={'accept-language': 'vi-VN,vi;q=0.9'})
        self.assertEqual(page.headers['Content-Language'], 'en')
        self.assertContains(page, 'Username')

    def test_admin_metadata_translates_without_changing_user_data(self):
        self.client.force_login(self.admin)
        for language in ('vi', 'en', 'vi'):
            self.client.cookies['django_language'] = language
            index = self.client.get('/admin/')
            self.assertContains(index, 'Thiết bị' if language == 'vi' else 'Devices')
            detail = self.client.get(f'/admin/inventory/device/{self.device.pk}/change/')
            self.assertEqual(detail.status_code, 200)
            self.assertContains(detail, 'Dashboard')
            self.assertContains(detail, 'Phiên bản dữ liệu' if language == 'vi' else 'Revision')
            listing = self.client.get('/admin/inventory/device/')
            self.assertEqual(listing.status_code, 200)
            calendar = self.client.get('/admin/jsi18n/')
            self.assertEqual(calendar.status_code, 200)
            self.assertEqual(calendar.headers['Content-Language'], language)
        self.device.refresh_from_db()
        self.assertEqual(self.device.name, 'Dashboard')
        self.assertEqual(Device._meta.verbose_name, 'device')

    def test_api_password_validation_remains_stable_under_both_cookies(self):
        self.client.force_login(self.admin)
        errors = []
        for language in ('vi', 'en'):
            self.client.cookies['django_language'] = language
            response = self.client.post('/api/users', {'username': 'validation-user', 'password': '1', 'role': 'Operator', 'admin_password': 'Locale-password-927!'}, content_type='application/json')
            self.assertEqual(response.status_code, 400)
            errors.append(response.json()['error'])
            self.assertIn('This password', errors[-1])
        self.assertEqual(errors[0], errors[1])
        self.assertFalse(User.objects.filter(username='validation-user').exists())

    def test_language_does_not_bypass_admin_or_csrf(self):
        self.client.force_login(self.operator)
        for language in ('vi', 'en'):
            self.client.cookies['django_language'] = language
            self.assertEqual(self.client.get('/admin/').status_code, 302)
            self.assertEqual(self.client.get('/api/roles').status_code, 403)
        protected = Client(enforce_csrf_checks=True)
        self.assertEqual(protected.post('/admin/language/', {'language': 'en'}).status_code, 403)

    def test_system_metadata_only_and_safe_redirect(self):
        with translation.override('vi'):
            self.assertEqual(ui_text('physical transactions'), 'Giao dịch thực tế')
            self.assertEqual(ui_text('configuration status'), 'Trạng thái cấu hình')
        response = self.client.post('/admin/language/', {'language': 'en', 'next': 'https://example.org/'})
        self.assertEqual(response.status_code, 302)
        self.assertNotIn('example.org', response.headers['Location'])

    def test_all_registered_admin_lists_use_localized_metadata(self):
        self.client.force_login(self.admin)
        for language in ('vi', 'en'):
            self.client.cookies['django_language'] = language
            for model in admin.site._registry:
                with self.subTest(language=language, model=model._meta.label):
                    response = self.client.get(reverse(f'admin:{model._meta.app_label}_{model._meta.model_name}_changelist'))
                    self.assertEqual(response.status_code, 200)
                    with translation.override(language):
                        self.assertEqual(response.context['opts'].verbose_name, ui_text(model._meta.verbose_name))

    def test_enum_cells_are_translated_but_name_and_note_cells_are_not(self):
        from .templatetags.ui_locale import system_cell
        with translation.override('vi'):
            self.assertIn('Nhập kho', system_cell('<td class="field-kind">INBOUND</td>'))
            for field in ('name', 'note', '__str__'):
                cell = f'<td class="field-{field}">Dashboard</td>'
                self.assertEqual(system_cell(cell), cell)
