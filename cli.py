import argparse

from genius_scraper.library import (
    add_album,
    add_song,
    list_items,
    migrate_legacy_angel_mercado,
)
from genius_scraper.sync import backfill_word_timings, sync_item_all, sync_item_track
from server import run_server


def _print_progress(stage: str, detail: str, current: int, total: int) -> None:
    print(f"[{stage}] ({current}/{total}) {detail}")


def main() -> None:
    parser = argparse.ArgumentParser(description="CLI de gestión de biblioteca y reproductor de letras.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_serve = sub.add_parser("serve", help="Inicia la aplicación web")
    p_serve.add_argument("--host", default="0.0.0.0")
    p_serve.add_argument("--port", type=int, default=8001)
    p_serve.add_argument("--reload", action="store_true")

    sub.add_parser("list", help="Lista los álbumes y canciones en la biblioteca")

    p_album = sub.add_parser("add-album", help="Añade un álbum desde Genius")
    p_album.add_argument("--url", type=str, default=None, help="URL del álbum en Genius")
    p_album.add_argument("--artist", type=str, default=None, help="Artista")
    p_album.add_argument("--title", type=str, default=None, help="Título del álbum")
    p_album.add_argument("--sync", action="store_true", help="Descargar audio y sincronizar con Whisper")

    p_song = sub.add_parser("add-song", help="Añade una canción suelta desde Genius")
    p_song.add_argument("--url", type=str, default=None, help="URL de la canción en Genius")
    p_song.add_argument("--artist", type=str, default=None, help="Artista")
    p_song.add_argument("--title", type=str, default=None, help="Título de la canción")
    p_song.add_argument("--youtube-url", type=str, default=None, help="URL explícita de YouTube")
    p_song.add_argument("--sync", action="store_true", help="Descargar audio y sincronizar con Whisper")

    p_sync = sub.add_parser("sync", help="Sincroniza audio y letra de un ítem existente")
    p_sync.add_argument("item_id", help="ID del ítem (usa 'list' para verlo)")
    p_sync.add_argument("--track", type=int, default=None, help="Número de pista concreto")
    p_sync.add_argument("--only-unsynced", action="store_true", help="Omitir pistas ya sincronizadas")
    p_sync.add_argument("--url", type=str, default=None, help="URL explícita de YouTube (con --track)")

    p_mig = sub.add_parser("migrate", help="Migra Ángel Mercado desde archivos heredados")
    p_mig.add_argument("--no-cover", action="store_true", help="No descargar portada desde Genius")

    p_words = sub.add_parser(
        "backfill-words",
        help="Añade timings por palabra a las pistas existentes (no re-transcribe)",
    )
    p_words.add_argument("--item", type=str, default=None, help="ID de un ítem concreto")

    args = parser.parse_args()

    if args.command == "serve":
        run_server(host=args.host, port=args.port, reload=args.reload)
    elif args.command == "list":
        items = list_items()
        if not items:
            print("Biblioteca vacía.")
            return
        for it in items:
            kind = "ÁLBUM" if it["type"] == "album" else "CANCIÓN"
            cover = "portada" if it["coverSrc"] else "sin portada"
            print(
                f"- {it['id']} | [{kind}] {it['artist']} — {it['title']} "
                f"| {it['syncedTrackCount']}/{it['trackCount']} sync | {cover}"
            )
    elif args.command == "add-album":
        item = add_album(
            url=args.url,
            artist=args.artist,
            title=args.title,
            sync_audio=args.sync,
            progress_cb=_print_progress,
        )
        print(f"Álbum guardado: {item['id']} ({item['trackCount']} pistas)")
    elif args.command == "add-song":
        item = add_song(
            url=args.url,
            artist=args.artist,
            title=args.title,
            youtube_url=args.youtube_url,
            sync_audio=args.sync,
            progress_cb=_print_progress,
        )
        print(f"Canción guardada: {item['id']} ({item['totalLines']} versos)")
    elif args.command == "sync":
        if args.track is not None:
            sync_item_track(
                item_id=args.item_id,
                track_number=args.track,
                explicit_url=args.url,
                progress_cb=_print_progress,
            )
        else:
            sync_item_all(
                item_id=args.item_id,
                only_unsynced=args.only_unsynced,
                progress_cb=_print_progress,
            )
    elif args.command == "migrate":
        res = migrate_legacy_angel_mercado(fetch_cover=not args.no_cover)
        if res:
            print(f"Migrado: {res['id']} ({res['syncedTrackCount']}/{res['trackCount']} pistas sync, portada={res['cover']})")
        else:
            print("No había datos heredados pendientes de migrar.")
    elif args.command == "backfill-words":
        res = backfill_word_timings(args.item)
        print(
            f"Actualizados {res['items']} ítems y {res['tracks']} pistas · "
            f"con caché Whisper: {res['with_cache']} · proporcional: {res['proportional']}"
        )


if __name__ == "__main__":
    main()
