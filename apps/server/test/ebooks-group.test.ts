import { describe, expect, it } from 'vitest';
import { formatOf, groupFiles } from '../src/ebooks/group.js';
import { parseName } from '../src/ebooks/names.js';

describe('names of ebook files', () => {
  it.each([
    ['George Orwell - 1984', ['George Orwell'], '1984'],
    ['Orwell, George - 1984', ['George Orwell'], '1984'],
    ['Ortega y Gasset, José - Meditaciones', ['José Ortega y Gasset'], 'Meditaciones'],
    ['José Ortega y Gasset - Meditaciones', ['José Ortega y Gasset'], 'Meditaciones'],
    ['George Duby y Michelle Perrot - Historia', ['George Duby', 'Michelle Perrot'], 'Historia'],
    ['René Goscinny, Albert Uderzo - Astérix', ['René Goscinny', 'Albert Uderzo'], 'Astérix'],
    ['René Goscinny ;Albert Uderzo - Astérix', ['René Goscinny', 'Albert Uderzo'], 'Astérix'],
    [
      'Foucault;Michel;Morey Farré;Miguel - Un diálogo',
      ['Michel Foucault', 'Miguel Morey Farré'],
      'Un diálogo',
    ],
    ['RM Verlag, S.L. - El llano en llamas', ['RM Verlag, S.L.'], 'El llano en llamas'],
    ['Ram&#xF3;n Andr&#xE9;s - Pensar', ['Ramón Andrés'], 'Pensar'],
    ['[] - Así era Lev Tolstói (I)', [], 'Así era Lev Tolstói (I)'],
    ['Euclides - Elementos V - IX', ['Euclides'], 'Elementos V - IX'],
    ['Roth, Joseph - Abril- Historia de un amor', ['Joseph Roth'], 'Abril: Historia de un amor'],
    ['Zweig, Stefan - ¿Fue él-', ['Stefan Zweig'], '¿Fue él?'],
    ['Ana Gil - Arte -bárbaro- y prerrománico', ['Ana Gil'], 'Arte -bárbaro- y prerrománico'],
    ['Ana Gil - El demonio- (Tres vidas)', ['Ana Gil'], 'El demonio (Tres vidas)'],
    ['J. CALONGE RUIZ, E. DE LA CRUZ - Vidas', ['J. Calonge Ruiz', 'E. de la Cruz'], 'Vidas'],
    ['Manual de uso', [], 'Manual de uso'],
    ['Ursula_K._Le_Guin_-_Tehanu', ['Ursula K. Le Guin'], 'Tehanu'],
  ])('%s', (name, authors, title) => {
    expect(parseName(name)).toEqual({ authors, title });
  });

  it('reads names written with combining accents', () => {
    expect(parseName('Ángel - Canción'.normalize('NFD'))).toEqual({ authors: ['Ángel'], title: 'Canción' });
  });
});

describe('files that are books', () => {
  it('goes by the extension', () => {
    expect(formatOf('A - B.EPUB')).toEqual({ format: 'epub', kind: 'ebook', base: 'A - B' });
    expect(formatOf('A - B.m4b')?.kind).toBe('audiobook');
    expect(formatOf('A - B.cbz')?.kind).toBe('comic');
    for (const name of ['cover.jpg', 'metadata.opf', 'epub', '.pdf', 'notes'])
      expect(formatOf(name)).toBeNull();
  });

  const file = (id: string, name: string, folderId = 'root') => ({
    id,
    name,
    folderId,
    format: formatOf(name)!.format,
  });
  const grouped = (files: ReturnType<typeof file>[], known: string[] = []) =>
    groupFiles(files, (id) => known.includes(id))
      .map((g) =>
        g.files
          .map((f) => f.id)
          .sort()
          .join('+'),
      )
      .sort();

  it('joins the formats of a book, whatever the order of the name', () => {
    const files = [file('1', 'Orwell, George - 1984.m4b'), file('2', 'GEORGE ORWELL - 1984.epub')];
    expect(grouped(files)).toEqual(['1+2']);
  });

  it('keeps apart other folders, other titles and repeated formats', () => {
    expect(grouped([file('1', 'A B - T.epub'), file('2', 'A B - T.pdf', 'other')])).toEqual(['1', '2']);
    expect(grouped([file('1', 'A B - T I.epub'), file('2', 'A B - T II.pdf')])).toEqual(['1', '2']);
    expect(grouped([file('1', 'A B - ?.epub'), file('2', 'A B - !.pdf')])).toEqual(['1', '2']);
    const twice = [file('1', 'A B - T.epub'), file('2', 'A B - T.epub'), file('3', 'A B - T.pdf')];
    expect(grouped(twice)).toEqual(['1+3', '2']);
    // The file already in the list keeps its formats when another one arrives.
    expect(grouped(twice, ['2', '3'])).toEqual(['1', '2+3']);
  });
});
