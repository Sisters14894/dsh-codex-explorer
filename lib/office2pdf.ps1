# Convert one Office document to PDF with the locally installed app (COM).
# Paths arrive as process arguments, never through a shell; the plugin only
# calls this with an allowlisted extension (doc/docx/rtf -> Word,
# ppt/pptx -> PowerPoint). Output is ppSaveAsPDF / wdFormatPDF.
# NOTE: locals must not collide with the parameter names ($App etc.) —
# PowerShell variables are case-insensitive and re-assigning a validated
# parameter re-runs its ValidateSet check.
param(
    [Parameter(Mandatory = $true)][ValidateSet('word', 'powerpoint')][string]$App,
    [Parameter(Mandatory = $true)][string]$InPath,
    [Parameter(Mandatory = $true)][string]$OutPath
)
$ErrorActionPreference = 'Stop'
$officeApp = $null
$officeDoc = $null
try {
    if ($App -eq 'powerpoint') {
        $officeApp = New-Object -ComObject PowerPoint.Application
        # (FileName, ReadOnly, Untitled, WithWindow) - WithWindow $false first;
        # some builds refuse it, then retry windowed.
        try {
            $officeDoc = $officeApp.Presentations.Open($InPath, $true, $false, $false)
        } catch {
            if ($null -eq $officeDoc) { $officeDoc = $officeApp.Presentations.Open($InPath, $true, $false, $true) }
        }
        if ($null -eq $officeDoc) { throw "could not open $InPath" }
        $officeDoc.SaveAs($OutPath, 32)  # ppSaveAsPDF
    } else {
        $officeApp = New-Object -ComObject Word.Application
        $officeApp.Visible = $false
        $officeApp.DisplayAlerts = 0
        $officeDoc = $officeApp.Documents.Open($InPath, $false, $true)
        if ($null -eq $officeDoc) { throw "could not open $InPath" }
        # Word paginates lazily in the background; force full layout and wait
        # until the page count stabilizes so the export never races it
        # (equation-heavy documents are the slow ones).
        $null = $officeDoc.Repaginate()
        $last = -1
        $stable = 0
        for ($i = 0; $i -lt 40 -and $stable -lt 2; $i++) {
            Start-Sleep -Milliseconds 250
            $pages = $officeDoc.ComputeStatistics(2)  # wdStatisticPages
            if ($pages -eq $last) { $stable = $stable + 1 } else { $stable = 0; $last = $pages }
        }
        $officeDoc.SaveAs2($OutPath, 17)  # wdFormatPDF
    }
} finally {
    if ($null -ne $officeDoc) {
        try { $officeDoc.Close($false) } catch {}
    }
    if ($null -ne $officeApp) {
        try { $officeApp.Quit() } catch {}
    }
}
