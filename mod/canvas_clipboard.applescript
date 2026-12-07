on run argv
    set destination to POSIX file (item 1 of argv)
    set outputFile to open for access destination with write permission
    try
        write (the clipboard as «class PNGf») to outputFile
        close access outputFile
    on error messageText number messageNumber
        close access outputFile
        error messageText number messageNumber
    end try
end run
