// Builds bookmarklet bodies from the files in public/bookmarklets/.
// "Grab video" is one bookmark for every site: it runs the half that matches the page it is clicked on.
export type BookmarkletName = 'grab' | 'whatsapp';

export async function bookmarkletBody(name: BookmarkletName, app: string,
  read: (file: string) => Promise<string>) {
  const head = `const APP=${JSON.stringify(app)};\n`;
  if (name === 'whatsapp') return `void((()=>{${head}${await read('whatsapp')}\n})())`;
  const [youtube, instagram] = await Promise.all([read('youtube'), read('instagram')]);
  return `void((()=>{${head}` +
    `if(/(^|\\.)youtube\\.com$/.test(location.hostname)){(()=>{\n${youtube}\n})()}\n` +
    `else{(()=>{\n${instagram}\n})()}\n})())`;
}
