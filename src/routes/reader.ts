import type { FastifyInstance } from 'fastify';
import { currentUser } from '../lib/auth.js';
import { loadMap, loadRoutes, loadTips, loadTrips } from '../lib/content.js';
import { isLocale, translator, type Locale } from '../lib/i18n.js';
import { render } from '../lib/render.js';
import { loadSettings } from '../lib/settings.js';

export async function readerRoutes(app: FastifyInstance): Promise<void> {
  app.get('/', async (request, reply) => {
    const user = currentUser(request);
    const settings = loadSettings();

    const locale: Locale = isLocale(settings['site.lang']) ? settings['site.lang'] : 'ru';
    const t = translator(locale);

    // Авторизованный видит черновики, гость — только опубликованное.
    const includeDrafts = user !== null;
    const trips = loadTrips(includeDrafts);
    const tips = loadTips(includeDrafts);
    const routes = loadRoutes();
    const map = loadMap(trips);

    const mapJson = JSON.stringify({
      tileUrl: settings['map.tileUrl'],
      attribution: settings['map.attribution'],
      maxZoom: settings['map.maxZoom'],
      center: { lat: settings['map.centerLat'], lng: settings['map.centerLng'], zoom: settings['map.zoom'] },
      plannedLabel: t('planned'),
      chapterLabel: t('chapter'),
      points: map.points,
      segments: map.segments,
      // </script> внутри данных закрыл бы тег раньше времени — экранируем
    }).replace(/</g, '\\u003c');

    const html = render(trips.length || tips.length ? 'reader' : 'empty', {
      s: settings,
      t,
      user,
      trips,
      tips,
      routes,
      map,
      mapJson,
    });

    return reply.type('text/html; charset=utf-8').send(html);
  });
}
