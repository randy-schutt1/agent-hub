import Game from '@/components/Game';
import { pixel, text } from '@/lib/fonts';

export default function Home() {
  return <Game fonts={{ pixel: pixel.style.fontFamily, text: text.style.fontFamily }} />;
}
