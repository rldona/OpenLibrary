/** What the library shows while it has no books: the three ways to start. */
import { Icon } from '../components/ui';
import { roomsOf } from '../lib/places';
import { flattenLocations, useLocations } from '../lib/queries';
import { navigate } from '../lib/router';
import { useI18n } from '../i18n';

export function Welcome({ onAdd }: { onAdd: () => void }) {
  const { t } = useI18n();
  const locs = useLocations();
  const rooms = roomsOf(flattenLocations(locs.data)).length;
  return (
    <>
      <div className="vh">
        <div>
          <h1 tabIndex={-1}>{t('welcome.title')}</h1>
          <p className="sub">{t('welcome.text')}</p>
        </div>
      </div>
      <ol className="welcome">
        <li className="panel">
          <h2>{t('welcome.places')}</h2>
          <p className="muted">
            {rooms
              ? t(rooms === 1 ? 'welcome.placesDone.one' : 'welcome.placesDone.other', { n: rooms })
              : t('welcome.placesText')}
          </p>
          <button
            type="button"
            className={`btn ${rooms ? '' : 'primary'}`}
            onClick={() => navigate(rooms ? '/locations' : '/locations?new=room')}
          >
            {t(rooms ? 'welcome.placesSee' : 'locations.createFirst')}
          </button>
        </li>
        <li className="panel">
          <h2>{t('welcome.book')}</h2>
          <p className="muted">{t('welcome.bookText')}</p>
          <button type="button" className={`btn ${rooms ? 'primary' : ''}`} onClick={onAdd}>
            <Icon name="plus" size={16} /> {t('book.add')}
          </button>
        </li>
        <li className="panel">
          <h2>{t('welcome.import')}</h2>
          <p className="muted">{t('welcome.importText')}</p>
          <button type="button" className="btn" onClick={() => navigate('/data')}>
            {t('data.import')}
          </button>
        </li>
      </ol>
    </>
  );
}
