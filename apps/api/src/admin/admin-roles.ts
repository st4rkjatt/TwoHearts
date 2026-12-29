export const ADMIN_ROLES = ['super_admin', 'moderator', 'support'] as const;
export type AdminRole = (typeof ADMIN_ROLES)[number];

export const ADMIN_PERMISSIONS = [
  'users.read',
  'users.act',
  'users.places',
  'reports',
  'deletions.read',
  'deletions.switch-off',
  'deletions.erase',
  'feedback.read',
  'feedback.act',
  'crashes',
  'metrics',
  /** To many people at once, and the reminder that goes out by itself. */
  'announce',
  /** Names and emails out of here, into a file. */
  'export',
  'team',
  'activity',
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

/** The only place that says who may do what. The website gets the list and shows only that. */
const ALLOWED: Record<AdminRole, readonly AdminPermission[]> = {
  super_admin: ADMIN_PERMISSIONS,
  moderator: [
    'users.read',
    'users.act',
    'users.places',
    'reports',
    'deletions.read',
    'deletions.switch-off',
    'feedback.read',
    'feedback.act',
    'crashes',
    'metrics',
  ],
  // Looks, and changes nothing. Not at reports, which hold messages, and not at phones and addresses.
  support: ['users.read', 'deletions.read', 'feedback.read', 'crashes', 'metrics'],
};

export const permissionsOf = (role: AdminRole): readonly AdminPermission[] => ALLOWED[role];
export const may = (role: AdminRole, permission: AdminPermission): boolean =>
  ALLOWED[role].includes(permission);
