
from pathlib import Path

# Dossier où se trouve le script Python
DOSSIER = Path(__file__).parent

# Extensions à fusionner
EXTENSIONS = {".js", ".html", ".css"}

# Fichier de sortie
FICHIER_SORTIE = DOSSIER / "fusion.txt"


def fusionner_fichiers():
    fichiers = sorted(
        f for f in DOSSIER.rglob("*")
        if f.is_file()
        and f.suffix.lower() in EXTENSIONS
        and f != FICHIER_SORTIE
    )

    with open(FICHIER_SORTIE, "w", encoding="utf-8") as sortie:

        for fichier in fichiers:
            nom = fichier.relative_to(DOSSIER)

            sortie.write("\n")
            sortie.write("=" * 80 + "\n")
            sortie.write(f"FICHIER : {nom}\n")
            sortie.write("=" * 80 + "\n\n")

            try:
                contenu = fichier.read_text(encoding="utf-8")
                sortie.write(contenu)
            except Exception as erreur:
                sortie.write(f"Erreur de lecture : {erreur}\n")

            sortie.write("\n\n")

    print(f"Fusion terminée !")
    print(f"{len(fichiers)} fichiers fusionnés.")
    print(f"Fichier créé : {FICHIER_SORTIE}")


if __name__ == "__main__":
    fusionner_fichiers()
