import ReactDOM from 'react-dom/client';
import '@xterm/xterm/css/xterm.css';
import { App } from './App';
import './styles.css';

// No StrictMode: its double mount would tear down and rebuild every terminal.
ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
