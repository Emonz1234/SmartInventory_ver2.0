from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from django.test import TestCase
from django.utils import timezone

from ipc_core.protocol import envelope, encode, topic
from .models import Device, Outbox, Receipt
from .mqtt import receive, run_worker
from .services import queue


class BackpressureTests(TestCase):
    def setUp(self):
        self.device = Device.objects.create(device_id='sim-backlog', device_type='IPCSIM',
                                            name='Backlog')

    def test_repeated_heartbeat_has_one_ack_and_can_reack_after_delivery(self):
        msg = envelope(self.device.pk, 'IPCSIM', 'status.heartbeat', {'serial_connected': True})
        route, raw = topic(self.device.pk, 'up', 'status'), encode(msg)
        for _ in range(10):
            receive(route, raw)
        self.assertEqual(Receipt.objects.count(), 1)
        ack = Outbox.objects.get(channel='ack')
        ack.acknowledged = True
        ack.sent_at = timezone.now()
        ack.save()
        receive(route, raw)
        ack.refresh_from_db()
        self.assertFalse(ack.acknowledged)
        self.assertIsNone(ack.sent_at)
        self.assertEqual(Outbox.objects.filter(channel='ack').count(), 1)

    def test_latest_lease_supersedes_pending_lease(self):
        for _ in range(3):
            queue(self.device, 'status', 'status.lease',
                  {'expires_at': (timezone.now() + timedelta(seconds=35)).isoformat(), 'revision': 1})
        self.assertEqual(Outbox.objects.filter(channel='status', acknowledged=False).count(), 1)

    def test_stale_heartbeat_does_not_grant_online_lease(self):
        msg = envelope(self.device.pk, 'IPCSIM', 'status.heartbeat', {})
        msg['timestamp'] = (timezone.now() - timedelta(minutes=5)).isoformat()
        receive(topic(self.device.pk, 'up', 'status'), encode(msg))
        self.device.refresh_from_db()
        self.assertIsNone(self.device.last_seen)
        self.assertFalse(Outbox.objects.filter(channel='status').exists())

    def run_one_batch(self, is_published):
        """One send loop of the worker; is_published(index, sent) tells whether that PUBACK has arrived."""
        sent = []

        def publish(route, raw, qos):
            index = len(sent)
            sent.append(route)
            return SimpleNamespace(wait_for_publish=lambda timeout: None,
                                   is_published=lambda: is_published(index, len(sent)))
        client = MagicMock(publish=publish)
        loops = iter([False, True])
        with patch('paho.mqtt.client.Client', return_value=client), patch('django.db.connections.close_all'), \
                patch('Server.inventory.mqtt.close_old_connections'), patch('Server.inventory.mqtt.time.sleep'), \
                patch.dict('os.environ', MQTT_HOST='x', MQTT_USERNAME='x', MQTT_PASSWORD='x', MQTT_TLS='0'):
            run_worker(SimpleNamespace(is_set=lambda: next(loops)))
        return sent

    def test_worker_sends_the_batch_without_waiting_for_each_puback(self):
        for index in range(20):
            queue(self.device, 'ack', 'ack.received', {}, correlation_id=f'message-{index}')
        # The broker confirms only once everything is on the wire, as when the network thread is busy receiving.
        self.run_one_batch(lambda index, total: total == 20)
        self.assertEqual(Outbox.objects.filter(acknowledged=True, sent_at__isnull=False).count(), 20)

    def test_message_without_puback_stays_pending(self):
        for index in range(3):
            queue(self.device, 'ack', 'ack.received', {}, correlation_id=f'message-{index}')
        self.assertEqual(len(self.run_one_batch(lambda index, total: index != 1)), 3)
        pending = Outbox.objects.get(acknowledged=False)
        self.assertIsNone(pending.sent_at)
        self.assertEqual(pending.attempts, 1)
