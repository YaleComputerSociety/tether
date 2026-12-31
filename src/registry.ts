export interface Endpoint {
  path: string;
  user: boolean;
  description: string;
  params?: string[];
  ttl?: number;
}

export interface App {
  name: string;
  keyHash: string;
  redirectUri?: string;
  endpoints: string[];
}

export interface Registry {
  products?: Record<string, Product>;
  providers: { [name: string]: string };
  endpoints: { [name: string]: Endpoint };
  apps: { [id: string]: App };
}

export const endpoints: Registry['endpoints'] = {
  'yalies/profile': {
    path: '/api/tether/profile',
    user: true,
    description: 'Profile information',
  },
  'yalies/academic': {
    path: '/api/tether/academic',
    user: true,
    description: 'Academic information',
  },
  'yalies/college': {
    path: '/api/tether/college',
    user: true,
    description: 'Residential college',
  },
  'coursetable/friends': {
    path: '/api/tether/friends',
    ttl: 900,
    user: true,
    description: 'Friends',
  },
  'coursetable/worksheet': {
    path: '/api/tether/worksheet',
    ttl: 300,
    user: true,
    description: 'Main worksheet, unless private',
    params: ['season'],
  },
  'coursetable/wishlist': {
    path: '/api/tether/wishlist',
    ttl: 300,
    user: true,
    description: 'Wishlist',
  },
};

export interface Product {
  name: string;
  description: string;
  url: string;
  icon: string;
  available: boolean;
  grouped?: boolean;
}
export const products: Record<string, Product> = {
  yalies: {
    name: 'Yalies',
    description: 'Yale student directory',
    url: 'https://yalies.io',
    icon: 'yalies.png',
    available: true,
  },
  coursetable: {
    name: 'CourseTable',
    description: 'Course planning',
    url: 'https://coursetable.com',
    icon: 'coursetable.png',
    available: true,
  },
  yaleclubs: {
    name: 'YaleClubs',
    description: 'Student organizations',
    url: 'https://yaleclubs.io',
    icon: 'yaleclubs.png',
    available: false,
    grouped: true,
  },
  yalemeals: {
    name: 'YaleMeals',
    description: 'Dining',
    url: 'https://apps.apple.com/us/app/yalemeals/id6755962674',
    icon: 'yale_meals_logo.png',
    grouped: true,
    available: false,
  },
  ymeets: {
    name: 'ymeets',
    description: 'Scheduling',
    url: 'https://ymeets.com',
    icon: 'ymeetslogo.png',
    grouped: true,
    available: false,
  },
  ylabs: {
    name: 'y/labs',
    description: 'Research',
    url: 'https://yalelabs.io',
    icon: 'ylabs.png',
    grouped: true,
    available: false,
  },
  yaleims: {
    name: 'YaleIMs',
    description: 'Intramurals',
    url: 'https://yaleims.com',
    icon: 'yims.png',
    grouped: true,
    available: false,
  },
  majoraudit: {
    name: 'MajorAudit',
    description: 'Degree planning',
    url: 'https://majoraudit.web.app',
    icon: 'majoraudit.png',
    grouped: true,
    available: false,
  },
};
export function allowed(reg: Registry, id: string, name: string) {
  const provider = name.split('/')[0]!;
  return (
    Object.hasOwn(reg.apps, id) &&
    reg.apps[id]!.endpoints.includes(name) &&
    Object.hasOwn(reg.endpoints, name) &&
    Object.hasOwn(reg.providers, provider) &&
    (reg.products ?? products)[id]?.available !== false &&
    (reg.products ?? products)[provider]?.available !== false
  );
}
export const validNetId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-z][a-z0-9]{1,7}$/.test(id);

// Preferences can be saved before a route is live. Only registered routes derive grants.
export function catalog(reg: Registry) {
  const metadata = reg.products ?? products;
  const ids = new Set(Object.keys(metadata));
  const scopes = new Set(
    Object.keys(endpoints).filter((name) =>
      Object.hasOwn(metadata, name.split('/')[0]!),
    ),
  );
  const routes: Record<string, string[]> = {};
  for (const [app, config] of Object.entries(reg.apps)) {
    routes[app] = config.endpoints.filter((name) => {
      const provider = name.split('/')[0]!;
      if (
        app === provider ||
        !allowed(reg, app, name) ||
        !reg.endpoints[name]!.user
      )
        return false;
      ids.add(app);
      ids.add(provider);
      scopes.add(name);
      return true;
    });
  }
  const items = [...ids].map((id) => ({
    id,
    name: metadata[id]?.name ?? reg.apps[id]?.name ?? id,
    icon: metadata[id]?.icon,
    endpoints: metadata[id]?.grouped
      ? [{ scope: 'all', description: 'All eligible permissions' }]
      : [...scopes]
          .filter((s) => s.startsWith(id + '/'))
          .map((scope) => ({
            scope,
            description: (reg.endpoints[scope] ?? endpoints[scope])!
              .description,
          })),
  }));
  return { items, routes };
}
