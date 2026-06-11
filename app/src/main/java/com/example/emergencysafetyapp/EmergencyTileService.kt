package com.example.emergencysafetyapp

import android.content.Intent
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

class EmergencyTileService : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        updateTile()
    }

    override fun onClick() {
        super.onClick()
        val serviceIntent = Intent(this, ShakeService::class.java)
        
        if (qsTile.state == Tile.STATE_ACTIVE) {
            stopService(serviceIntent)
            qsTile.state = Tile.STATE_INACTIVE
        } else {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(serviceIntent)
            } else {
                startService(serviceIntent)
            }
            qsTile.state = Tile.STATE_ACTIVE
        }
        qsTile.updateTile()
    }

    private fun updateTile() {
        // You might want to check if the service is actually running
        // For simplicity, we'll just check the current tile state
        qsTile.label = "Safety Guard"
        qsTile.updateTile()
    }
}