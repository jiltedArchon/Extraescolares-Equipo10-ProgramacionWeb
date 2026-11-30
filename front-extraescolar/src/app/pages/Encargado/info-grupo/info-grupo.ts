import { Location } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { finalize, forkJoin } from 'rxjs';
import { ApiService } from '../../../core/api.service';
import { AuthService } from '../../../core/auth.service';
import { esInscripcionVigente } from '../../../core/constantes';
import { DatosService } from '../../../core/datos.service';
import { CarreraApi, GrupoVista } from '../../../core/models';
import { EncargadoLayoutComponent } from '../../../components/Encargado/encargado-layout/encargado-layout';

const CARRERAS: Record<number, string> = {
  1: 'Ingenieria Civil',
  2: 'Ingenieria Electrica',
  3: 'Ingenieria Quimica',
  4: 'Ingenieria en Sistemas Computacionales',
};

interface Grupo {
  nombre: string;
  periodo: string;
  grupo: string;
  aula: string;
  horario: string;
  cupo: number;
}

interface Estudiante {
  nombre: string;
  numeroControl: string;
  carrera: string;
}

@Component({
  imports: [EncargadoLayoutComponent],
  selector: 'app-info-grupo',
  styleUrl: './info-grupo.css',
  templateUrl: './info-grupo.html',
})
export class InfoGrupo {
  private readonly location = inject(Location);
  private readonly route = inject(ActivatedRoute);
  private readonly auth = inject(AuthService);
  private readonly datos = inject(DatosService);
  private readonly api = inject(ApiService);

  readonly busqueda = signal('');

  readonly grupo = signal<Grupo>({
    nombre: '',
    periodo: '',
    grupo: '',
    aula: '',
    horario: '',
    cupo: 0,
  });

  readonly estudiantes = signal<Estudiante[]>([]);
  readonly cargando = signal(true);
  readonly error = signal('');

  readonly estudiantesFiltrados = computed(() => {
    const termino = this.normalizar(this.busqueda().trim());
    const lista = this.estudiantes();
    if (!termino) return lista;
    return lista.filter((estudiante) =>
      [estudiante.nombre, estudiante.numeroControl, estudiante.carrera].some((valor) =>
        this.normalizar(valor).includes(termino)
      )
    );
  });

  constructor() {
    this.route.queryParamMap.subscribe((params) => {
      this.cargarGrupo(Number(params.get('id')) || 0);
    });
  }

  onBuscar(texto: string): void {
    this.busqueda.set(texto);
  }

  limpiarBusqueda(): void {
    this.busqueda.set('');
  }

  private normalizar(texto: string): string {
    return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  }

  regresar(): void {
    this.location.back();
  }

  descargarPdf(): void {
    const grupo = this.grupo();
    const lineas = [
      `${grupo.nombre} - Grupo ${grupo.grupo}`,
      `Periodo: ${grupo.periodo}`,
      `Horario: ${grupo.horario} | Aula: ${grupo.aula} | Cupo: ${grupo.cupo}`,
      '',
      'No.  Nombre  Numero de control  Carrera',
      ...this.estudiantes().map(
        (estudiante, indice) =>
          `${indice + 1}. ${estudiante.nombre} | ${estudiante.numeroControl} | ${estudiante.carrera}`
      ),
    ];
    const contenido = [
      'BT',
      '/F1 11 Tf',
      '50 760 Td',
      '14 TL',
      ...lineas.map((linea) => `(${this.escaparPdf(linea)}) Tj T*`),
      'ET',
    ].join('\n');

    const objetos = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      `<< /Length ${contenido.length} >>\nstream\n${contenido}\nendstream`,
    ];

    let pdf = '%PDF-1.4\n';
    const desplazamientos: number[] = [];
    objetos.forEach((objeto, indice) => {
      desplazamientos.push(pdf.length);
      pdf += `${indice + 1} 0 obj\n${objeto}\nendobj\n`;
    });
    const inicioXref = pdf.length;
    pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
    desplazamientos.forEach((desplazamiento) => {
      pdf += `${String(desplazamiento).padStart(10, '0')} 00000 n \n`;
    });
    pdf += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${inicioXref}\n%%EOF`;

    const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = 'lista-estudiantes.pdf';
    enlace.click();
    URL.revokeObjectURL(url);
  }

  cerrarSesion(): void {
    this.auth.logout();
  }

  private cargarGrupo(id: number): void {
    this.cargando.set(true);
    this.error.set('');

    forkJoin([
      this.datos.grupos(),
      this.datos.listarInscripciones(),
      this.datos.listarUsuarios(),
      this.datos.listarCarreras(),
    ])
      .pipe(finalize(() => this.cargando.set(false)))
      .subscribe({
        next: ([grupos, inscripciones, usuarios, carreras]) => {
          const vista = grupos.find((grupo) => grupo.id === id);
          if (!vista) {
            this.estudiantes.set([]);
            this.error.set('No tienes acceso a este grupo.');
            return;
          }
          this.grupo.set(this.mapearGrupo(vista));
          this.estudiantes.set(
            inscripciones
              .filter(
                (inscripcion) =>
                  inscripcion.idGrupo === id && esInscripcionVigente(inscripcion.estatus)
              )
              .flatMap((inscripcion) => {
                const usuario = usuarios.find((item) => item.idUsuario === inscripcion.idUsuario);
                if (!usuario) {
                  return [];
                }
                return [
                  {
                    nombre: [usuario.nombre, usuario.apellidoP, usuario.apellidoM]
                      .filter(Boolean)
                      .join(' '),
                    numeroControl: usuario.noDeControl || '-',
                    carrera: this.nombreCarrera(usuario.idCarrera, carreras),
                  },
                ];
              })
          );
        },
        error: (error: unknown) => {
          this.estudiantes.set([]);
          this.error.set(this.api.mensaje(error));
        },
      });
  }

  private mapearGrupo(vista: GrupoVista): Grupo {
    const dias = vista.dias?.length ? vista.dias.join(', ') : '';
    const horas =
      vista.horaInicio && vista.horaFin
        ? `${vista.horaInicio}-${vista.horaFin}`
        : vista.horaInicio || vista.horaFin || '';
    return {
      nombre: vista.actividad,
      periodo: vista.periodo,
      grupo: vista.clave,
      aula: vista.lugar || 'Por asignar',
      horario: [dias, horas].filter(Boolean).join(' '),
      cupo: vista.cupoActual,
    };
  }

  private nombreCarrera(id: number | null | undefined, carreras: CarreraApi[]): string {
    return carreras.find((carrera) => carrera.idCarrera === id)?.nombre ?? (id ? CARRERAS[id] ?? '-' : '-');
  }

  private escaparPdf(texto: string): string {
    return texto
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[\\()]/g, '\\$&');
  }
}
