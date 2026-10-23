import { Routes } from '@angular/router';
import { Inicio } from './pages/inicio/inicio';
import { Productos } from './pages/productos/productos';

export const routes: Routes = [
  { path: '', component: Inicio },
  { path: 'productos', component: Productos },
];
