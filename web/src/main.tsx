import '@fontsource-variable/instrument-sans';
import '@fontsource-variable/vazirmatn';
import '@fontsource-variable/jetbrains-mono';
import './index.css';
import { createRoot } from 'react-dom/client';
import { App } from './app.tsx';

createRoot(document.getElementById('root')!).render(<App />);
