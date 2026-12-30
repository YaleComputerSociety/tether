export interface Endpoint {
  path: string;
  user: boolean;
  description: string;
  params?: string[];
}

export interface App {
  name: string;
  keyHash: string;
  redirectUri: string;
  endpoints: string[];
}

export interface Registry {
  providers: { [name: string]: string };
  endpoints: { [name: string]: Endpoint };
  apps: { [id: string]: App };
}

export const endpoints: Registry['endpoints'] = {
  'coursetable/friends': {
    path: '/api/tether/friends',
    user: true,
    description: 'your CourseTable friends',
  },
  'coursetable/worksheet': {
    path: '/api/tether/worksheet',
    user: true,
    description: 'your main CourseTable worksheet, unless it is private',
    params: ['season'],
  },
  'coursetable/wishlist': {
    path: '/api/tether/wishlist',
    user: true,
    description: 'your CourseTable wishlist',
  },
};

export const apps: Registry['apps'] = {};
