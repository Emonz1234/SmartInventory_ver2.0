from django.core.exceptions import PermissionDenied
from .models import RolePermission, RoleDefinition
from django.contrib.auth import get_user_model

PERMISSIONS = [
    "dashboard.view",
    "ipc.view",
    "ipc.manage",
    "cabinet.view",
    "cabinet.control",
    "environment.view",
    "alarm.view",
    "alarm.acknowledge",
    "inventory.view",
    "inventory.create",
    "inventory.update",
    "inventory.delete",
    "inventory.move",
    "user.view",
    "user.manage",
    "role.manage",
    "audit.view",
    "system.manage",
]
SOURCE_DOMAIN = {"REAL": "IPC", "SIMULATION": "IPCSIM"}

# These ceilings identify business responsibilities, independently of display
# names. Custom grants may narrow capabilities/scopes, never expand them.
ROLE_PERMISSIONS = {
    "Admin": frozenset(PERMISSIONS),
    "Operator": frozenset({
        "dashboard.view", "ipc.view", "ipc.manage", "cabinet.view",
        "cabinet.control", "environment.view", "alarm.view",
        "alarm.acknowledge", "system.manage",
    }),
    "Storekeeper": frozenset({
        "dashboard.view", "environment.view", "alarm.view", "inventory.view",
        "inventory.create", "inventory.update", "inventory.delete", "inventory.move",
    }),
}


def business_role(group):
    definition = RoleDefinition.objects.filter(role=group).first()
    return definition.business_role if definition else (group.name if group.name in ROLE_PERMISSIONS else None)


def account_role(user):
    """Read trusted database state, even when the caller has prefetched groups."""
    if not getattr(user, "is_authenticated", False):
        return None
    account = get_user_model().objects.filter(pk=user.pk, is_active=True).first()
    if account is None:
        return None
    # Existing Django superusers are the only implicit Admin mapping.
    if account.is_superuser:
        return "Admin"
    groups = list(account.groups.all())
    return business_role(groups[0]) if len(groups) == 1 else None


def initialize_roles():
    """Idempotent setup used by bootstrap/demo commands, never grants users roles."""
    from django.contrib.auth.models import Group
    for name, permissions in ROLE_PERMISSIONS.items():
        definition = RoleDefinition.objects.filter(builtin_name=name).first()
        group, created = (definition.role, False) if definition else Group.objects.get_or_create(name=name)
        if name != 'Admin':
            RoleDefinition.objects.get_or_create(role=group, defaults={'business_role': name, 'builtin_name': name})
        RolePermission.objects.filter(role=group).exclude(permission__in=permissions).delete()
        for permission in (permissions if created or not definition else {'environment.view', 'alarm.view'}):
            # Topology bootstrap must preserve an existing narrower source scope.
            if not RolePermission.objects.filter(role=group, permission=permission).exists():
                RolePermission.objects.create(role=group, permission=permission, scope="ALL")
        # Operator/Storekeeper must not acquire Django-admin model permissions.
        group.permissions.clear()


def source(domain):
    return "REAL" if domain == "IPC" else "SIMULATION"


def allowed(user, permission, scope):
    role = account_role(user)
    if scope not in {"REAL", "SIMULATION", "ALL"} or permission not in ROLE_PERMISSIONS.get(role, ()):
        return False
    if role == "Admin":
        return True
    return RolePermission.objects.filter(
        role__user=user, permission=permission, scope__in=[scope, "ALL"]
    ).exists()


def require(user, permission, scope="ALL"):
    if not allowed(user, permission, scope):
        raise PermissionDenied("Permission or source scope denied")


def sources(request, permission):
    selected = request.GET.get("source_type", "REAL")
    if selected not in ("REAL", "SIMULATION", "ALL"):
        raise ValueError("Invalid source_type")
    values = list(SOURCE_DOMAIN) if selected == "ALL" else [selected]
    values = [s for s in values if allowed(request.user, permission, s)]
    if not values:
        raise PermissionDenied("Permission or source scope denied")
    return values
